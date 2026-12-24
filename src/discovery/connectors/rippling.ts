import type { JobPosting } from "@app/domain/types";
import type { Fetcher } from "@app/net/fetcher";
import pLimit from "p-limit";
import { makePostingId } from "../posting-id";
import { fetchFeed } from "./fetch-feed";
import { RipplingFeed, RipplingJobDetail } from "./schemas";
import type { AtsConnector, ConnectorResult } from "./types";

// Rippling's public API host. The careers site's own copy of this API (ats.rippling.com/api) has sat
// behind a Cloudflare challenge (403) since 2026-12-18 (#288). The list is v2, a job is v1.
const API_BASE = "https://api.rippling.com/platform/api/ats";
// The most the API allows. Its order isn't stable across pages: a 240-job board read 50 at a time
// repeated 6 jobs and never listed 6 others, while one page listed them all.
const PAGE_SIZE = 1000;
const MAX_PAGES = 2; // bound a single company to ~2000 roles
const DETAIL_CONCURRENCY = 6; // per-company cap on the follow-up description fetches

type RipplingJobRef = {
  id: string;
  title: string;
  url: string;
  location?: string;
  remote?: boolean;
};

/** Join one job's location names (Rippling lists one or more) into a single display string. */
function joinLocations(locations: { name: string }[] | undefined): string | undefined {
  const names = (locations ?? []).map((l) => l.name).filter(Boolean);
  return names.length > 0 ? names.join("; ") : undefined;
}

/**
 * Derive the remote flag from Rippling's per-location workplaceType array.
 * Any REMOTE location → true; locations present but all non-remote → false; absent → undefined.
 */
function resolveRipplingRemote(
  locations: { workplaceType?: string }[] | undefined,
): boolean | undefined {
  if (locations === undefined || locations.length === 0) return undefined;
  if (locations.some((l) => l.workplaceType === "REMOTE")) return true;
  // All locations have a workplaceType present → determinably on-site/hybrid.
  if (locations.every((l) => l.workplaceType !== undefined)) return false;
  return undefined;
}

/**
 * Connector for Rippling-hosted boards (`ats.rippling.com/{slug}`). Rippling exposes a public JSON
 * jobs API (no auth), so these resolve fast like the other ATS connectors instead of falling to the
 * browser. The list endpoint omits the description, so each posting's detail page is fetched
 * (bounded concurrency) for the full text; a posting whose detail can't be read falls back to
 * title + location.
 *
 * `boardToken` here is the board slug (the first careers-URL path segment), which is also stamped as
 * each posting's `company` so liveness re-checks can re-derive the feed (see `connectorBySource`).
 */
export class RipplingConnector implements AtsConnector {
  readonly source = "rippling";

  async fetchPostings(slug: string, fetcher: Fetcher): Promise<ConnectorResult> {
    const listResult = await this.listJobs(slug, fetcher);
    if (!listResult.ok) return listResult;

    const fetchedAt = new Date();
    const limit = pLimit(DETAIL_CONCURRENCY);
    const postings = await Promise.all(
      listResult.jobs.map((job) =>
        limit(async () => {
          const description = await this.fetchDescription(slug, job, fetcher);
          return {
            id: makePostingId({ source: this.source, title: job.title, url: job.url }),
            company: slug,
            title: job.title,
            url: job.url,
            source: this.source,
            description,
            ...(job.location !== undefined ? { location: job.location } : {}),
            ...(job.remote !== undefined ? { remote: job.remote } : {}),
            fetchedAt,
          } satisfies JobPosting;
        }),
      ),
    );

    return { ok: true, postings, ...(listResult.partial ? { partial: listResult.partial } : {}) };
  }

  /** Page through the jobs list, collecting job refs (id + title + url + location). */
  private async listJobs(
    slug: string,
    fetcher: Fetcher,
  ): Promise<
    { ok: true; jobs: RipplingJobRef[]; partial?: string } | { ok: false; warning: string }
  > {
    const jobs: RipplingJobRef[] = [];
    const seen = new Set<string>();
    let repeats = 0;
    // The page count the first page reports.
    let totalPages: number | undefined;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      // Ungrouped, a job open in several places is listed once per place under the same id, which
      // would read as jobs repeating across pages.
      const url = `${API_BASE}/v2/board/${slug}/jobs?page=${page}&pageSize=${PAGE_SIZE}&groupJobsByLocation=true`;
      const result = await fetchFeed(fetcher, url, RipplingFeed);
      if (!result.ok) {
        // A first-page failure is a real warning. A later page failing truncates the list, which is
        // reported as `partial` so the missing jobs aren't read as closed.
        return page === 0
          ? result
          : { ok: true, jobs, partial: `page ${page + 1} failed: ${result.warning}` };
      }

      if (page === 0) totalPages = result.data.totalPages;
      const before = seen.size;
      for (const job of result.data.items) {
        // A job on two pages means the order shifted between them, so another job was missed.
        if (seen.has(job.id)) {
          repeats += 1;
          continue;
        }
        seen.add(job.id);
        jobs.push({
          id: job.id,
          title: job.name,
          url: job.url,
          location: joinLocations(job.locations),
          remote: resolveRipplingRemote(job.locations),
        });
      }

      const empty = result.data.items.length === 0;
      const atLastPage = totalPages !== undefined && page + 1 >= totalPages;
      // A full last page isn't the end: a job posted mid-read pushes the others along, so read one
      // more page in case it left an open job behind.
      // A page of only jobs already read means the board ignores the page number: stop.
      const stalled = !empty && seen.size === before;
      if (!empty && !stalled && !(atLastPage && result.data.items.length < PAGE_SIZE)) continue;
      // The list ended: early (an empty page before the last one reported), or with repeats.
      if (empty && totalPages !== undefined && page < totalPages) {
        return { ok: true, jobs, partial: `ended at page ${page + 1} of ${totalPages}` };
      }
      if (repeats > 0)
        return { ok: true, jobs, partial: `${repeats} job(s) repeated across pages` };
      return { ok: true, jobs };
    }

    // Ran out of pages before the board did: the list is cut short.
    return { ok: true, jobs, partial: `stopped after ${MAX_PAGES} pages` };
  }

  /** Fetch a job's full description from its detail endpoint; fall back to title + location. */
  private async fetchDescription(
    slug: string,
    job: RipplingJobRef,
    fetcher: Fetcher,
  ): Promise<string> {
    const fallback = job.location ? `${job.title} — ${job.location}` : job.title;
    const detailUrl = `${API_BASE}/v1/board/${slug}/jobs/${job.id}`;
    const result = await fetchFeed(fetcher, detailUrl, RipplingJobDetail);
    if (!result.ok) return fallback;
    const description = result.data.description.role?.trim();
    return description || fallback;
  }
}
