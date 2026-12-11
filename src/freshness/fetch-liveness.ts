import { connectorBySource } from "@app/discovery/connectors/registry";
import type { JobPosting } from "@app/domain/types";
import type { Fetcher } from "@app/net/fetcher";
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
  deps: { fetcher: Fetcher },
): Promise<LivenessSignal> {
  const connector = connectorBySource[posting.source];
  if (connector) {
    const result = await connector.fetchPostings(posting.company, deps.fetcher);
    if (!result.ok) {
      return { kind: "ats-feed", feedAvailable: false, postingPresent: false };
    }
    return boardSignal(
      result.postings.some((p) => p.id === posting.id),
      result.partial,
    );
  }

  return fetchHttpLivenessSignal(posting, deps);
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

/**
 * Liveness signals for a group of postings that share one ATS board (same `source` + `company`),
 * fetching that board's feed exactly once. This collapses what would otherwise be one full-feed
 * fetch per stale posting into one per company. Postings without a board connector fall back to a
 * per-posting HTTP re-check of their own URL (each has a distinct URL, so there's nothing to share).
 * Returns a signal per input posting, keyed by posting id. Never throws.
 */
export async function fetchLivenessSignalsForBoard(
  source: string,
  company: string,
  postings: readonly JobPosting[],
  deps: { fetcher: Fetcher },
): Promise<Map<string, LivenessSignal>> {
  const connector = connectorBySource[source];
  if (!connector) {
    const entries = await Promise.all(
      postings.map(
        async (posting) => [posting.id, await fetchHttpLivenessSignal(posting, deps)] as const,
      ),
    );
    return new Map(entries);
  }

  const result = await connector.fetchPostings(company, deps.fetcher);
  if (!result.ok) {
    const unknown: LivenessSignal = {
      kind: "ats-feed",
      feedAvailable: false,
      postingPresent: false,
    };
    return new Map(postings.map((posting) => [posting.id, unknown]));
  }
  const present = new Set(result.postings.map((p) => p.id));
  return new Map(
    postings.map((posting) => [posting.id, boardSignal(present.has(posting.id), result.partial)]),
  );
}

/**
 * The signal for one posting from a board read that succeeded. A posting missing from a partial
 * read (a later page failed, some jobs couldn't be read) may still be open, so that's inconclusive
 * rather than proof it's gone.
 */
function boardSignal(present: boolean, partial: string | undefined): LivenessSignal {
  if (present) return { kind: "ats-feed", feedAvailable: true, postingPresent: true };
  return { kind: "ats-feed", feedAvailable: partial === undefined, postingPresent: false };
}
