import { connectorBySource } from "@app/discovery/connectors/registry";
import type { AtsConnector } from "@app/discovery/connectors/types";
import type { JobPosting } from "@app/domain/types";
import type { Fetcher } from "@app/net/fetcher";
import pLimit from "p-limit";
import type { LivenessSignal } from "./detect-liveness";

/**
 * Produce the `LivenessSignal` that Plan 1's `detectLiveness` consumes. For an
 * ATS-sourced posting we re-fetch the board feed and report whether the posting's id is
 * still present (and whether the feed was even reachable, so a transient failure reads
 * as "unknown" rather than "expired"); for anything else (the browser fallback) we
 * re-fetch its URL and emit the raw HTTP signal. Never throws — a failed re-fetch is
 * inconclusive, not proof of removal.
 */
export async function fetchLivenessSignal(
  posting: JobPosting,
  deps: LivenessDeps,
): Promise<LivenessSignal> {
  const connector = boardConnector(posting.source);
  if (connector) {
    const result = await connector.fetchPostings(posting.company, deps.fetcher);
    if (!result.ok) {
      return { kind: "ats-feed", feedAvailable: false, postingPresent: false };
    }
    const postingPresent = result.postings.some((p) => p.id === posting.id);
    // A cut-short list (`partial`) can't show a posting is gone: absent reads as unreachable.
    return { kind: "ats-feed", feedAvailable: postingPresent || !result.partial, postingPresent };
  }

  return fetchHttpLivenessSignal(posting, deps);
}

type LivenessDeps = { fetcher: Fetcher };

function boardConnector(source: string): AtsConnector | undefined {
  return Object.hasOwn(connectorBySource, source) ? connectorBySource[source] : undefined;
}

async function fetchHttpLivenessSignal(
  posting: JobPosting,
  deps: { fetcher: Fetcher },
): Promise<LivenessSignal> {
  try {
    const res = await deps.fetcher.fetch(posting.url);
    return {
      kind: "http",
      statusCode: res.statusCode,
      finalUrl: res.finalUrl,
      originalUrl: posting.url,
      bodyText: res.bodyText,
    };
  } catch {
    // Timeout / invalid URL: statusCode 0 maps to "unknown" in detectLiveness.
    return {
      kind: "http",
      statusCode: 0,
      finalUrl: posting.url,
      originalUrl: posting.url,
      bodyText: "",
    };
  }
}

/** In-flight cap for the per-URL re-check of one group, matching the crawl's tight-lane cap. */
const HTTP_RECHECK_CONCURRENCY = 2;

/**
 * Liveness signals for a group of postings that share one ATS board (same `source` + `company`),
 * fetching that board's feed exactly once. This collapses what would otherwise be one full-feed
 * fetch per stale posting into one per company. Postings without a board connector fall back to a
 * per-posting HTTP re-check of their own URL (each has a distinct URL, so there's nothing to share).
 * Returns a signal per input posting, keyed by posting id. Never throws.
 *
 * The per-URL fallback is capped at `HTTP_RECHECK_CONCURRENCY` in-flight requests, so a board with
 * many stale postings (all on one host) isn't hit with all of them at once. A cut-short board read
 * (`partial`) confirms the postings it lists, but an absent one reads as unreachable, not gone.
 */
export async function fetchLivenessSignalsForBoard(
  source: string,
  company: string,
  postings: readonly JobPosting[],
  deps: LivenessDeps,
): Promise<Map<string, LivenessSignal>> {
  const connector = boardConnector(source);
  if (!connector) {
    const limit = pLimit(HTTP_RECHECK_CONCURRENCY);
    const entries = await Promise.all(
      postings.map((posting) =>
        limit(async () => [posting.id, await fetchHttpLivenessSignal(posting, deps)] as const),
      ),
    );
    return new Map(entries);
  }

  const result = await connector.fetchPostings(company, deps.fetcher);
  const present = result.ok ? new Set(result.postings.map((p) => p.id)) : null;
  const complete = result.ok && !result.partial;
  return new Map(
    postings.map((posting): [string, LivenessSignal] => {
      const found = present?.has(posting.id) ?? false;
      return [
        posting.id,
        { kind: "ats-feed", feedAvailable: found || complete, postingPresent: found },
      ];
    }),
  );
}
