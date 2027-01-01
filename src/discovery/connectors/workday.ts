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
import { fetchFeed } from "./fetch-feed";
import { pagedReadEnd } from "./paging";
import { WorkdayFeed, WorkdayJobDetail } from "./schemas";
import type { AtsConnector, ConnectorContext, ConnectorResult } from "./types";

const PAGE_SIZE = 20;
const MAX_PAGES = 50; // bound a single company to ~1,000 roles (past that the read is `partial`)
const DETAIL_CONCURRENCY = 3; // per-company cap on the follow-up description fetches

// Some Workday tenants 403 a non-browser client; present an ordinary desktop Chrome.
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** Sent on every Workday request, job-page re-checks included. */
export const WORKDAY_HEADERS = { "user-agent": DESKTOP_UA };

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
 * Whether a Workday job page says its job is still posted, or undefined when it doesn't say. Workday
 * answers 200 with the same app shell for an open job and a closed one; the shell's `window.workday`
 * config tells them apart with `postingAvailable: true` or `false` (`null` on a page that isn't
 * about one job).
 */
export function workdayPostingAvailable(html: string): boolean | undefined {
  const start = html.indexOf("window.workday");
  if (start === -1) return undefined;
  // Only the config's own script counts: another one may use the same name for something else.
  const [config = ""] = html.slice(start).split("</script", 1);
  const value = /\bpostingAvailable["']?\s*:\s*(true|false|null)\b/.exec(config)?.[1];
  return value === "true" ? true : value === "false" ? false : undefined;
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

    const listResult = await this.listJobs(wd, fetcher);
    if (!listResult.ok) return listResult;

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
          const description = await this.fetchDescription(wd, job, fetcher);
          if (description !== undefined) {
            fresh.push({ url: job.url, fingerprint: job.fingerprint, description, fetchedAt });
          }
          // A failed refresh of an unchanged job keeps its cached description rather than
          // degrading to title + location.
          const prior = cached.get(job.url);
          const stale = prior?.fingerprint === job.fingerprint ? prior.description : undefined;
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
          id: makePostingId({ source: this.source, title: job.title, url: job.url }),
          company: wd.tenant,
          title: job.title,
          url: job.url,
          source: this.source,
          description: descriptions.get(job.url) ?? fallbackDescription(job),
          location: job.locationsText,
          fetchedAt,
        }) satisfies JobPosting,
    );

    return { ok: true, postings, ...(listResult.partial ? { partial: listResult.partial } : {}) };
  }

  /** Page through the CXS jobs list, collecting job refs (title + path + location). */
  private async listJobs(
    wd: WorkdaySite,
    fetcher: Fetcher,
  ): Promise<
    { ok: true; jobs: WorkdayJobRef[]; partial?: string } | { ok: false; warning: string }
  > {
    const apiUrl = `https://${wd.host}/wday/cxs/${wd.tenant}/${wd.site}/jobs`;
    const jobs: WorkdayJobRef[] = [];
    // Workday reports the real total only on the first page (later pages say 0).
    let total: number | undefined;
    const seen = new Set<string>();

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const offset = page * PAGE_SIZE;
      const init: FetchInit = {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          ...WORKDAY_HEADERS,
        },
        body: JSON.stringify({ appliedFacets: {}, limit: PAGE_SIZE, offset, searchText: "" }),
      };
      const result = await fetchFeed(fetcher, apiUrl, WorkdayFeed, init);
      if (!result.ok) {
        // A first-page failure is a real warning. A later page failing truncates the list, which is
        // reported as `partial` so the missing jobs aren't read as closed.
        return page === 0
          ? result
          : { ok: true, jobs, partial: `page ${page + 1} failed: ${result.warning}` };
      }

      const before = seen.size;
      for (const job of result.data.jobPostings) {
        seen.add(job.externalPath);
        jobs.push({
          title: job.title,
          externalPath: job.externalPath,
          locationsText: job.locationsText,
        });
      }

      if (page === 0) total = result.data.total;
      const end = pagedReadEnd({
        pageLength: result.data.jobPostings.length,
        pageSize: PAGE_SIZE,
        total,
        distinct: seen.size,
        added: seen.size - before,
      });
      if (end.kind === "done") return { ok: true, jobs };
      if (end.kind === "partial") return { ok: true, jobs, partial: end.reason };
    }

    // Ran out of pages before the board did: the list is cut short.
    return { ok: true, jobs, partial: `stopped after ${MAX_PAGES} pages` };
  }

  /** Fetch a job's full description from its detail endpoint; `undefined` when it can't be read. */
  private async fetchDescription(
    wd: WorkdaySite,
    job: WorkdayJobRef,
    fetcher: Fetcher,
  ): Promise<string | undefined> {
    const detailUrl = `https://${wd.host}/wday/cxs/${wd.tenant}/${wd.site}${job.externalPath}`;
    const result = await fetchFeed(fetcher, detailUrl, WorkdayJobDetail, {
      headers: WORKDAY_HEADERS,
    });
    if (!result.ok) return undefined;
    return result.data.jobPostingInfo.jobDescription?.trim() || undefined;
  }
}

/** A job's description when its detail can't be read: title + location. Never cached. */
function fallbackDescription(job: WorkdayJobRef): string {
  return job.locationsText ? `${job.title} — ${job.locationsText}` : job.title;
}
