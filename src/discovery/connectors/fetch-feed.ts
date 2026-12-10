import { errorMessage } from "@app/net/error-message";
import type { Fetcher, FetchInit, FetchResponse } from "@app/net/fetcher";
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
  /** Also retry a request that failed outright (connection reset, timeout), not just a 429. */
  networkErrors?: boolean;
  /** Retry no more once this returns true (the scan's time budget is spent): the last response or
   *  error stands, instead of a backoff sleep past the deadline. */
  giveUp?: () => boolean;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Render a zod issue path as `jobs[3].workplaceType` so a schema warning names the culprit. */
export function formatIssuePath(path: readonly PropertyKey[]): string {
  return path
    .map((key, i) => (typeof key === "number" ? `[${key}]` : `${i === 0 ? "" : "."}${String(key)}`))
    .join("");
}

/**
 * Fetch a URL, retrying throttled (429) responses with backoff. ATS hosts like Workday rate-limit by
 * client IP across every tenant, so a burst of companies on one host trips it. Never throws: a
 * network error resolves to `{ ok: false }`.
 */
export async function fetchWithRetry(
  fetcher: Fetcher,
  url: string,
  init?: FetchInit,
  retry: FeedRetryOptions = {},
): Promise<{ ok: true; res: FetchResponse } | { ok: false; warning: string }> {
  const delays = retry.delaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const sleep = retry.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt += 1) {
    let res: FetchResponse;
    try {
      res = await fetcher.fetch(url, init);
    } catch (error) {
      const delay = delays[attempt];
      if (!retry.networkErrors || delay === undefined || retry.giveUp?.()) {
        return { ok: false, warning: `request failed: ${errorMessage(error)}` };
      }
      await sleep(delay);
      continue;
    }
    const delay = delays[attempt];
    if (!RETRYABLE_STATUSES.has(res.statusCode) || delay === undefined || retry.giveUp?.()) {
      return { ok: true, res };
    }
    await sleep(delay);
  }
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
  const fetched = await fetchWithRetry(fetcher, url, init, retry);
  if (!fetched.ok) return fetched;
  const { res } = fetched;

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
