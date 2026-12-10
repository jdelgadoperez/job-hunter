import type { JobPosting } from "@app/domain/types";
import type { Fetcher, FetchInit } from "@app/net/fetcher";
import pLimit from "p-limit";
import {
  type CachedDescription,
  type CachedDescriptionEntry,
  descriptionFingerprint,
  planDetailFetches,
} from "../description-cache";
import { makePostingId } from "../posting-id";
import { type FeedRetryOptions, fetchFeed } from "./fetch-feed";
import { WorkdayFeed, WorkdayJobDetail } from "./schemas";
import {
  type AtsConnector,
  type ConnectorContext,
  type ConnectorResult,
  DEADLINE_NOTE,
} from "./types";

const PAGE_SIZE = 20;
const MAX_PAGES = 10; // bound a single company to ~200 roles
const DETAIL_CONCURRENCY = 3; // per-company cap on the follow-up description fetches

// Some Workday tenants 403 a non-browser client; present an ordinary desktop Chrome.
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const UA_HEADERS = { "user-agent": DESKTOP_UA };

type WorkdaySite = { host: string; tenant: string; site: string };
type WorkdayJobRef = { title: string; externalPath: string; locationsText?: string };

/**
 * Parse a Workday careers URL into the pieces of its CXS jobs API endpoint:
 * `https://{tenant}.{dc}.myworkdayjobs.com/[locale/]{site}` →
 * `{ host, tenant, site }`. Returns null for anything that isn't a Workday URL.
 */
export function parseWorkdayUrl(careersUrl: string): WorkdaySite | null {
  let url: URL;
  try {
    url = new URL(careersUrl);
  } catch {
    return null;
  }
  if (!url.hostname.endsWith(".myworkdayjobs.com")) return null;
  const tenant = url.hostname.split(".")[0];
  // The site is the last path segment (a leading locale like /en-US/ is ignored).
  const site = url.pathname.split("/").filter(Boolean).at(-1);
  if (!tenant || !site) return null;
  return { host: url.hostname, tenant, site };
}

/**
 * Connector for Workday-hosted boards (`*.myworkdayjobs.com`). Workday exposes a public JSON jobs
 * API (the CXS endpoint the careers SPA itself calls), so these resolve fast like the other ATS
 * connectors instead of falling to the browser. The list endpoint omits the description, so each
 * posting's detail page is fetched (bounded concurrency) to get the full text; a posting whose
 * detail can't be read falls back to title + location.
 *
 * `boardToken` here is the full careers URL (resolve-ats passes it through) since Workday needs the
 * host/tenant/site, not a single slug.
 */
export class WorkdayConnector implements AtsConnector {
  readonly source = "workday";

  // Workday rate-limits by client IP across every tenant; discover() runs Workday companies in their
  // own lane capped at 2, so with DETAIL_CONCURRENCY this bounds in-flight Workday requests to 6.
  async fetchPostings(
    careersUrl: string,
    fetcher: Fetcher,
    context: ConnectorContext = {},
  ): Promise<ConnectorResult> {
    const wd = parseWorkdayUrl(careersUrl);
    if (!wd) return { ok: false, warning: `unrecognized Workday URL: ${careersUrl}` };

    // Past the scan's time budget, stop requesting and post what's been read, flagged partial.
    const pastDeadline = context.pastDeadline ?? (() => false);
    // No 429 backoff sleeps past the deadline either.
    const retry: FeedRetryOptions = { giveUp: pastDeadline };
    const listResult = await this.listJobs(wd, fetcher, retry, pastDeadline);
    if (!listResult.ok) return listResult;
    // `timedOut`: the deadline cut the job list (roles missing). `detailsCut`: it only skipped detail
    // fetches, so some postings carry a cached or title-only description.
    const timedOut = listResult.timedOut === true;
    let detailsCut = false;

    const fetchedAt = context.now?.() ?? new Date();
    // Offset paging can return a job twice if the list shifts mid-crawl; keep the first copy so a
    // job is fetched, cached, and posted once.
    const byUrl = new Map<string, WorkdayJobRef & { url: string; fingerprint: string }>();
    for (const job of listResult.jobs) {
      const url = new URL(`/${wd.site}${job.externalPath}`, `https://${wd.host}`).href;
      if (byUrl.has(url)) continue;
      const fingerprint = descriptionFingerprint({ title: job.title, location: job.locationsText });
      byUrl.set(url, { ...job, url, fingerprint });
    }
    const jobs = [...byUrl.values()];

    // Reuse cached descriptions for unchanged jobs so a scan only pays a detail request for new,
    // changed, or due-for-refresh jobs. Any cache error degrades to fetching everything.
    const cache = context.descriptionCache;
    let cached = new Map<string, CachedDescription>();
    if (cache) {
      try {
        cached = await cache.getDescriptions(jobs.map((job) => job.url));
      } catch {
        cached = new Map();
      }
    }
    const plan = planDetailFetches(jobs, cached, fetchedAt);

    const descriptions = new Map(plan.reuse.map(({ job, description }) => [job.url, description]));
    const fresh: CachedDescriptionEntry[] = [];
    const limit = pLimit(DETAIL_CONCURRENCY);
    await Promise.all(
      plan.fetch.map((job) =>
        limit(async () => {
          // A failed (or, past the budget, skipped) refresh of an unchanged job keeps its cached
          // description rather than degrading to title + location.
          const prior = cached.get(job.url);
          const stale = prior?.fingerprint === job.fingerprint ? prior.description : undefined;
          if (pastDeadline()) {
            detailsCut = true;
            descriptions.set(job.url, stale ?? fallbackDescription(job));
            return;
          }
          const description = await this.fetchDescription(wd, job, fetcher, retry);
          if (description !== undefined) {
            fresh.push({ url: job.url, fingerprint: job.fingerprint, description, fetchedAt });
          }
          descriptions.set(job.url, description ?? stale ?? fallbackDescription(job));
        }),
      ),
    );
    if (cache && fresh.length > 0) {
      try {
        await cache.putDescriptions(fresh);
      } catch {
        // Best-effort: the postings are still correct, the next scan just refetches.
      }
    }

    const postings = jobs.map(
      (job) =>
        ({
          id: makePostingId({ company: wd.tenant, title: job.title, url: job.url }),
          company: wd.tenant,
          title: job.title,
          url: job.url,
          source: this.source,
          description: descriptions.get(job.url) ?? fallbackDescription(job),
          location: job.locationsText,
          fetchedAt,
        }) satisfies JobPosting,
    );

    return {
      ok: true,
      postings,
      ...(timedOut || detailsCut ? { partial: DEADLINE_NOTE } : {}),
      ...(timedOut ? { timedOut: true } : {}),
    };
  }

  /** Page through the CXS jobs list, collecting job refs (title + path + location). */
  private async listJobs(
    wd: WorkdaySite,
    fetcher: Fetcher,
    retry: FeedRetryOptions,
    pastDeadline: () => boolean,
  ): Promise<
    { ok: true; jobs: WorkdayJobRef[]; timedOut?: true } | { ok: false; warning: string }
  > {
    const apiUrl = `https://${wd.host}/wday/cxs/${wd.tenant}/${wd.site}/jobs`;
    const jobs: WorkdayJobRef[] = [];

    for (let page = 0; page < MAX_PAGES; page += 1) {
      // The first page always runs, so a started crawl yields something (at most one page past).
      if (page > 0 && pastDeadline()) return { ok: true, jobs, timedOut: true };
      const offset = page * PAGE_SIZE;
      const init: FetchInit = {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", ...UA_HEADERS },
        body: JSON.stringify({ appliedFacets: {}, limit: PAGE_SIZE, offset, searchText: "" }),
      };
      const result = await fetchFeed(fetcher, apiUrl, WorkdayFeed, init, retry);
      if (!result.ok) {
        // A first-page failure is a real warning; a later page failing just truncates the list.
        if (page === 0) return result;
        // A retry given up at the deadline can be what failed this page: the list is cut by it.
        return pastDeadline() ? { ok: true, jobs, timedOut: true } : { ok: true, jobs };
      }

      for (const job of result.data.jobPostings) {
        jobs.push({
          title: job.title,
          externalPath: job.externalPath,
          locationsText: job.locationsText,
        });
      }

      const fetched = offset + result.data.jobPostings.length;
      const done =
        result.data.jobPostings.length === 0 ||
        (result.data.total !== undefined && fetched >= result.data.total);
      if (done) break;
    }

    return { ok: true, jobs };
  }

  /** Fetch a job's full description from its detail endpoint; `undefined` when it can't be read. */
  private async fetchDescription(
    wd: WorkdaySite,
    job: WorkdayJobRef,
    fetcher: Fetcher,
    retry: FeedRetryOptions,
  ): Promise<string | undefined> {
    const detailUrl = `https://${wd.host}/wday/cxs/${wd.tenant}/${wd.site}${job.externalPath}`;
    const init = { headers: UA_HEADERS };
    const result = await fetchFeed(fetcher, detailUrl, WorkdayJobDetail, init, retry);
    if (!result.ok) return undefined;
    return result.data.jobPostingInfo.jobDescription?.trim() || undefined;
  }
}

/** A job's description when its detail can't be read: title + location. Never cached. */
function fallbackDescription(job: WorkdayJobRef): string {
  return job.locationsText ? `${job.title} — ${job.locationsText}` : job.title;
}
