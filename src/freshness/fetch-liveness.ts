import { connectorBySource } from "@app/discovery/connectors/registry";
import { SITEMAP_SOURCE } from "@app/discovery/connectors/sitemap-jobs";
import type { AtsConnector } from "@app/discovery/connectors/types";
import { parseWorkdayUrl, WORKDAY_HEADERS } from "@app/discovery/connectors/workday";
import { PoliteSites } from "@app/discovery/polite-site";
import type { JobPosting } from "@app/domain/types";
import type { Fetcher, FetchResponse } from "@app/net/fetcher";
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

type LivenessDeps = {
  fetcher: Fetcher;
  /** The scan's careers sites, so re-checks keep the manners (and stops) of its crawl. */
  politeSites?: PoliteSites;
};

function boardConnector(source: string): AtsConnector | undefined {
  return Object.hasOwn(connectorBySource, source) ? connectorBySource[source] : undefined;
}

async function fetchHttpLivenessSignal(
  posting: JobPosting,
  deps: LivenessDeps,
): Promise<LivenessSignal> {
  // Timeout, invalid URL, robots.txt or a block: statusCode 0 maps to "unknown" in detectLiveness.
  const inconclusive: LivenessSignal = {
    kind: "http",
    statusCode: 0,
    finalUrl: posting.url,
    originalUrl: posting.url,
    bodyText: "",
  };
  try {
    const res = await fetchJobPage(posting, deps);
    if (!res) return inconclusive;
    return {
      kind: "http",
      statusCode: res.statusCode,
      finalUrl: res.finalUrl,
      originalUrl: posting.url,
      bodyText: res.bodyText,
    };
  } catch {
    return inconclusive;
  }
}

/** The posting's own page, or undefined when its site says not to read it. */
async function fetchJobPage(
  posting: JobPosting,
  deps: LivenessDeps,
): Promise<FetchResponse | undefined> {
  if (posting.source === SITEMAP_SOURCE) {
    const url = new URL(posting.url);
    const got = await (deps.politeSites ?? new PoliteSites(deps.fetcher)).at(url).recheck(url);
    return got.kind === "response" ? got.res : undefined;
  }
  // A rendered careers page's postings live on the page itself or beside it: when this scan was told
  // not to read the site, neither does the re-check.
  if (posting.source === "browser" && deps.politeSites) {
    const url = new URL(posting.url);
    if (await deps.politeSites.known(url)?.pageRefusal(url)) return undefined;
  }
  // Some Workday companies refuse a client that doesn't look like a browser, as on the crawl.
  const init = parseWorkdayUrl(posting.url) ? { headers: WORKDAY_HEADERS } : undefined;
  return deps.fetcher.fetch(posting.url, init);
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
    // One spacing and one robots.txt read for the group, even when the caller shares none.
    const shared = { ...deps, politeSites: deps.politeSites ?? new PoliteSites(deps.fetcher) };
    // A site takes only so many re-checks per scan (fewer with a long `Crawl-delay`). Start
    // somewhere else each time, so postings that stay open don't keep the rest from their turn.
    const start = Math.floor(Math.random() * postings.length);
    const rotated = [...postings.slice(start), ...postings.slice(0, start)];
    const entries = await Promise.all(
      rotated.map((posting) =>
        limit(async () => [posting.id, await fetchHttpLivenessSignal(posting, shared)] as const),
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
