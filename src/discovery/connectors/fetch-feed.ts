import { errorMessage } from "@app/net/error-message";
import type { Fetcher, FetchInit } from "@app/net/fetcher";
import type { ZodType } from "zod";

export type FeedResult<T> = { ok: true; data: T } | { ok: false; warning: string };

/** "Too many requests": slow down and try again, rather than a real failure. */
const RETRYABLE_STATUSES = new Set([429]);
/** Waits before each retry of a throttled request (so up to 3 retries, ~17s worst case). */
const DEFAULT_RETRY_DELAYS_MS = [2_000, 5_000, 10_000];

export type FeedRetryOptions = {
  /** Backoff before each retry; its length is the retry budget. `[]` disables retries. */
  delaysMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Render a zod issue path as `jobs[3].workplaceType` so a schema warning names the culprit. */
export function formatIssuePath(path: readonly PropertyKey[]): string {
  return path
    .map((key, i) => (typeof key === "number" ? `[${key}]` : `${i === 0 ? "" : "."}${String(key)}`))
    .join("");
}

/**
 * The shared network boundary for every JSON feed (ATS connectors + the company
 * directory source): fetch, guard the status, parse JSON, and validate with zod —
 * returning a discriminated result instead of throwing. Centralizing it here means the
 * "degrade with a warning, never crash" contract is implemented once rather than copied
 * into each connector, and a failure is always observable to the caller. `init` carries
 * non-GET request options (e.g. Workday's POST body).
 */
export async function fetchFeed<T>(
  fetcher: Fetcher,
  url: string,
  schema: ZodType<T>,
  init?: FetchInit,
  retry: FeedRetryOptions = {},
): Promise<FeedResult<T>> {
  const delays = retry.delaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const sleep = retry.sleep ?? defaultSleep;
  let res: Awaited<ReturnType<Fetcher["fetch"]>>;
  // Throttled responses (429) are retried with backoff: ATS hosts like Workday rate-limit by
  // client IP across every tenant, so a burst of companies on one host trips it.
  for (let attempt = 0; ; attempt += 1) {
    try {
      res = await fetcher.fetch(url, init);
    } catch (error) {
      return { ok: false, warning: `request failed: ${errorMessage(error)}` };
    }
    const delay = delays[attempt];
    if (!RETRYABLE_STATUSES.has(res.statusCode) || delay === undefined) break;
    await sleep(delay);
  }

  if (res.statusCode < 200 || res.statusCode >= 300) {
    return { ok: false, warning: `unexpected status ${res.statusCode}` };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(res.bodyText);
  } catch {
    return { ok: false, warning: "response was not valid JSON" };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const path = formatIssuePath(parsed.error.issues[0]?.path ?? []);
    return {
      ok: false,
      warning: `response failed schema validation${path ? ` at ${path}` : ""}`,
    };
  }

  return { ok: true, data: parsed.data };
}
