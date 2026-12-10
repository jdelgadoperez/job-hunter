import type { JobPosting } from "@app/domain/types";
import type { Fetcher } from "@app/net/fetcher";
import pLimit from "p-limit";
import { z } from "zod";
import { fetchCareersPage, PAGE_HEADERS } from "../careers-page";
import {
  type CachedDescription,
  type CachedDescriptionEntry,
  descriptionFingerprint,
  planDetailFetches,
} from "../description-cache";
import { makePostingId } from "../posting-id";
import { type FeedRetryOptions, fetchWithRetry } from "./fetch-feed";
import {
  type AtsConnector,
  type ConnectorContext,
  type ConnectorResult,
  DEADLINE_NOTE,
  joinPartial,
} from "./types";

/**
 * Phenom career sites (often on the employer's own domain, e.g. `careers.example.com/us/en`) have
 * no public jobs API, but every page server-renders its data in a script: `var phApp = phApp ||
 * {config}; phApp.ddo = {data}; …`. Both objects are plain JSON. The search page's
 * `ddo.eagerLoadRefineSearch` lists 10 jobs per page (`?from=N`), and a job page's
 * `ddo.jobDetail.data.job` holds the full description. Their robots rules allow job and
 * search-results pages (they disallow apply, sign-in, chatbot and tracking paths).
 */

const PAGE_SIZE = 10;
/** Bounds one site to 3,000 jobs (300 page requests). Large employers list ~2,000. */
const MAX_PAGES = 300;
const DETAIL_CONCURRENCY = 3;
/** Search passes per scan at most (see the sitemap note in `fetchPostings`). */
const MAX_PASSES = 3;
/** Pages in a row with no new job before a pass gives up (the site ignores `from`). */
const MAX_BARREN_PAGES = 3;
/** Search pages in a row that fail (after retries) before a pass gives up. */
const MAX_FAILED_PAGES = 3;
/** Child sitemaps followed from a sitemap index. */
const MAX_SITEMAP_FILES = 20;
/**
 * Job pages fetched per site per scan. A first scan of a large site would otherwise send thousands;
 * jobs past the cap use the list's teaser and skills, uncached, and get their page on a later scan.
 */
const MAX_DETAIL_FETCHES = 200;

const CONFIG_MARKER = "var phApp = phApp || ";
const DDO_MARKER = "phApp.ddo = ";

/** Read the JSON object that starts at `start` (a `{`), respecting strings; undefined if malformed. */
function readJsonObject(text: string, start: number): unknown {
  if (text[start] !== "{") return undefined;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

function readAssigned(html: string, marker: string): unknown {
  const at = html.indexOf(marker);
  return at === -1 ? undefined : readJsonObject(html, at + marker.length);
}

const PhenomConfig = z.object({ baseUrl: z.string() }).passthrough();

/**
 * The site's base URL (`https://careers.example.com/us/en/`) when `html` is a Phenom page, else
 * null. The base must be on the same host as the page it came from, so a page can't point the
 * connector at another site.
 */
export function detectPhenomSite(html: string, pageUrl: string): string | null {
  const parsed = PhenomConfig.safeParse(readAssigned(html, CONFIG_MARKER));
  if (!parsed.success) return null;
  try {
    const base = new URL(parsed.data.baseUrl);
    if (base.protocol !== "https:" || base.hostname !== new URL(pageUrl).hostname) return null;
    // Drop any query or fragment: the base is joined with relative paths (search-results, job/…).
    const path = `${base.origin}${base.pathname}`;
    return path.endsWith("/") ? path : `${path}/`;
  } catch {
    return null;
  }
}

/** Phenom sends `null` for some absent fields; read it as missing rather than rejecting the job. */
const optionalString = z
  .string()
  .nullish()
  .transform((v) => v ?? undefined);

const PhenomJob = z
  .object({
    jobId: z.string().min(1),
    title: z.string().min(1),
    location: optionalString,
    cityStateCountry: optionalString,
    postedDate: optionalString,
    descriptionTeaser: optionalString,
    ml_skills: z
      .array(z.string())
      .nullish()
      .transform((v) => v ?? undefined),
  })
  .passthrough();
type PhenomJob = z.infer<typeof PhenomJob>;

const PhenomSearch = z
  .object({
    eagerLoadRefineSearch: z
      .object({
        totalHits: z.number().optional(),
        data: z.object({ jobs: z.array(z.unknown()) }).passthrough(),
      })
      .passthrough(),
  })
  .passthrough();

const PhenomJobDetail = z
  .object({
    jobDetail: z
      .object({
        data: z
          .object({
            job: z.object({ description: optionalString }).passthrough().nullish(),
          })
          .passthrough(),
      })
      .passthrough(),
  })
  .passthrough();

/** Phenom's slug: runs of anything but letters and digits become `-`. Only cosmetic: the job id
 *  alone selects the job. */
export function phenomSlug(title: string): string {
  return title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "job";
}

/** The job page for a job. Robots rules disallow any path containing "apply", so such a slug is
 *  swapped for a neutral one (the page still resolves by id). */
export function phenomJobUrl(base: string, job: { jobId: string; title: string }): string {
  const slug = phenomSlug(job.title);
  const url = new URL(`job/${encodeURIComponent(job.jobId)}/${slug}`, base);
  return url.pathname.toLowerCase().includes("apply")
    ? new URL(`job/${encodeURIComponent(job.jobId)}/job`, base).href
    : url.href;
}

/** `2026-11-09T00:00:00.000+0000` → Date (the offset lacks the colon ISO wants). */
function parsePostedDate(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

type JobRef = PhenomJob & { url: string; fingerprint: string; place?: string };

/**
 * Connector for Phenom career sites. `boardToken` is the site's base URL (see `detectPhenomSite`):
 * discovery probes careers pages that no host rule recognizes and routes Phenom ones here.
 * Descriptions come from each job's page and are cached like Workday's, so only new or changed
 * jobs cost a request.
 */
export class PhenomConnector implements AtsConnector {
  readonly source = "phenom";

  /** `retry` tunes the backoff (tests pass a no-op sleep). */
  constructor(private readonly retry: FeedRetryOptions = {}) {}

  async fetchPostings(
    baseUrl: string,
    fetcher: Fetcher,
    context: ConnectorContext = {},
  ): Promise<ConnectorResult> {
    let host: string;
    try {
      host = new URL(baseUrl).hostname;
    } catch {
      return { ok: false, warning: `unrecognized Phenom site URL: ${baseUrl}` };
    }

    // Past the scan's time budget, stop requesting and post what's been read (see `partial` below).
    const pastDeadline = context.pastDeadline ?? (() => false);
    const retry: FeedRetryOptions = { ...this.retry, giveUp: pastDeadline };
    const first = await this.listJobs(baseUrl, fetcher, retry, pastDeadline);
    if (!first.ok) return first;
    // `timedOut`: the deadline cut the job list (roles missing). `detailsCut`: it only skipped job
    // pages, so some postings carry a cached or teaser description.
    let timedOut = first.timedOut === true;
    let detailsCut = false;
    const listed = new Map(first.jobs.map((job) => [job.jobId, job]));

    // Search pages come back in a shifting order (jobs posted the same day swap places between
    // requests), so one pass repeats some jobs and never shows others. The sitemap lists every job
    // id: re-page while that's cheaper than fetching the missing jobs one by one, then fetch the rest.
    const wanted = timedOut ? null : await readSitemapJobIds(baseUrl, fetcher, retry, pastDeadline);
    // A sitemap dropped at the deadline can't recover what search missed: the list may be short.
    if (!wanted && pastDeadline()) timedOut = true;
    let missing = wanted ? [...wanted].filter((id) => !listed.has(id)) : [];
    for (let pass = 1; pass < MAX_PASSES && missing.length > first.pages; pass += 1) {
      if (pastDeadline()) {
        timedOut = true;
        break;
      }
      const again = await this.listJobs(baseUrl, fetcher, retry, pastDeadline);
      if (!again.ok) break;
      if (again.timedOut) timedOut = true;
      const before = listed.size;
      for (const job of again.jobs) if (!listed.has(job.jobId)) listed.set(job.jobId, job);
      // Nothing new: the rest are likely closed jobs the sitemap still lists; fetch them directly.
      if (listed.size === before) break;
      // A failed extra pass loses nothing the first pass found; the jobs still missing are counted
      // below.
      missing = missing.filter((id) => !listed.has(id));
    }

    const fetchedAt = context.now?.() ?? new Date();
    const toRef = (job: PhenomJob): JobRef => {
      const place = job.cityStateCountry ?? job.location;
      return {
        ...job,
        place,
        url: phenomJobUrl(baseUrl, job),
        fingerprint: descriptionFingerprint({ title: job.title, location: place }),
      };
    };

    // Jobs only the sitemap knows: their page holds the whole job. They come first in the per-scan
    // page budget, since without it they'd be left out entirely.
    const descriptions = new Map<string, string>();
    const fresh: CachedDescriptionEntry[] = [];
    const limit = pLimit(DETAIL_CONCURRENCY);
    // At most half the page budget, so newly listed jobs still get their descriptions.
    const gapIds = missing.slice(0, MAX_DETAIL_FETCHES / 2);
    const recovered: JobRef[] = [];
    let gone = 0;
    await Promise.all(
      gapIds.map((jobId) =>
        limit(async () => {
          if (pastDeadline()) {
            timedOut = true;
            return;
          }
          const detail = await fetchJobDetail(
            phenomJobUrl(baseUrl, { jobId, title: "job" }),
            fetcher,
            retry,
          );
          if (detail === "gone") gone += 1;
          if (!detail || detail === "gone" || detail.job?.jobId !== jobId) return;
          const ref = toRef(detail.job);
          recovered.push(ref);
          if (detail.description) {
            descriptions.set(ref.url, detail.description);
            fresh.push({
              url: ref.url,
              fingerprint: ref.fingerprint,
              description: detail.description,
              fetchedAt,
            });
          }
        }),
      ),
    );
    // Sitemaps can lag behind closed jobs; those aren't missing.
    const unlisted = missing.length - recovered.length - gone;

    const jobs = [...[...listed.values()].map(toRef), ...recovered];
    const cache = context.descriptionCache;
    let cached = new Map<string, CachedDescription>();
    if (cache) {
      try {
        cached = await cache.getDescriptions(jobs.map((job) => job.url));
      } catch {
        cached = new Map();
      }
    }
    const plan = planDetailFetches(
      jobs.filter((job) => !descriptions.has(job.url)),
      cached,
      fetchedAt,
    );
    const toFetch = plan.fetch.slice(0, Math.max(0, MAX_DETAIL_FETCHES - gapIds.length));
    for (const { job, description } of plan.reuse) descriptions.set(job.url, description);
    await Promise.all(
      toFetch.map((job) =>
        limit(async () => {
          // A job left unfetched keeps its cached description or the list's teaser, as past the cap.
          if (pastDeadline()) {
            detailsCut = true;
            return;
          }
          const detail = await fetchJobDetail(job.url, fetcher, retry);
          const description = typeof detail === "object" ? detail.description : undefined;
          if (description !== undefined) {
            fresh.push({ url: job.url, fingerprint: job.fingerprint, description, fetchedAt });
            descriptions.set(job.url, description);
          }
        }),
      ),
    );
    if (cache && fresh.length > 0) {
      try {
        await cache.putDescriptions(fresh);
      } catch {
        // Best-effort: the next scan refetches.
      }
    }

    const company = context.companyName?.trim() || host;
    const postings = jobs.map((job) => {
      const postedAt = parsePostedDate(job.postedDate);
      return {
        // The id hashes the host, not the display name, so renaming a company keeps its postings.
        id: makePostingId({ company: host, title: job.title, url: job.url }),
        company,
        title: job.title,
        url: job.url,
        source: this.source,
        description: descriptions.get(job.url) ?? staleFor(cached, job) ?? fallbackDescription(job),
        ...(job.place ? { location: job.place } : {}),
        ...(postedAt ? { postedAt } : {}),
        fetchedAt,
      } satisfies JobPosting;
    });
    // With a sitemap, what's still missing is the measure of a partial list (a failed search page
    // whose jobs were recovered lost nothing); without one, the first pass's own account.
    let partial = wanted ? undefined : first.partial;
    if (wanted && unlisted > 0) {
      const gap = `${unlisted} of the sitemap's ${wanted.size} jobs weren't read this scan`;
      partial = first.partial ? `${gap} (${first.partial})` : gap;
    }
    partial = joinPartial(partial, timedOut || detailsCut ? DEADLINE_NOTE : undefined);
    return {
      ok: true,
      postings,
      ...(partial ? { partial } : {}),
      ...(timedOut ? { timedOut: true } : {}),
    };
  }

  /** One pass over the search results. The first page failing is a warning; a later one truncates. */
  private async listJobs(
    baseUrl: string,
    fetcher: Fetcher,
    retry: FeedRetryOptions,
    pastDeadline: () => boolean,
  ): Promise<
    | { ok: true; jobs: PhenomJob[]; pages: number; partial?: string; timedOut?: true }
    | { ok: false; warning: string }
  > {
    const jobs: PhenomJob[] = [];
    const seen = new Set<string>();
    let barren = 0;
    let failedInRow = 0;
    const failures: string[] = [];
    let page = 0;
    for (; page < MAX_PAGES; page += 1) {
      // The first page always runs, so a started crawl yields something (at most one page past).
      if (page > 0 && pastDeadline()) {
        const partial = failures.length ? skippedPages(failures) : undefined;
        return { ok: true, jobs, pages: page, timedOut: true, ...(partial ? { partial } : {}) };
      }
      const from = page * PAGE_SIZE;
      const url = new URL("search-results", baseUrl);
      url.searchParams.set("from", String(from));
      url.searchParams.set("s", "1");
      // Large sites drop the odd connection mid-crawl, so search pages retry those too.
      const result = await fetchDdo(url.href, fetcher, PhenomSearch, {
        ...retry,
        networkErrors: true,
      });
      if (!result.ok) {
        if (page === 0) return result;
        // Skip a page that keeps failing (the sitemap fill-in can recover its jobs); several in a
        // row ends the pass.
        failures.push(result.warning);
        failedInRow += 1;
        if (failedInRow >= MAX_FAILED_PAGES) {
          // A retry given up at the deadline can be what failed these pages.
          const timedOut = pastDeadline() ? { timedOut: true as const } : {};
          return { ok: true, jobs, pages: page + 1, partial: skippedPages(failures), ...timedOut };
        }
        continue;
      }
      failedInRow = 0;

      const search = result.data.eagerLoadRefineSearch;
      let added = 0;
      for (const raw of search.data.jobs) {
        const job = PhenomJob.safeParse(raw);
        if (!job.success || seen.has(job.data.jobId)) continue;
        seen.add(job.data.jobId);
        jobs.push(job.data);
        added += 1;
      }
      const reachedEnd =
        search.data.jobs.length === 0 ||
        (search.totalHits !== undefined && from + search.data.jobs.length >= search.totalHits);
      if (reachedEnd) {
        return {
          ok: true,
          jobs,
          pages: page + 1,
          ...(failures.length ? { partial: skippedPages(failures) } : {}),
        };
      }
      // Shifting order can make one page all repeats; several in a row means the site ignores
      // `from`, so stop.
      barren = added === 0 ? barren + 1 : 0;
      if (barren >= MAX_BARREN_PAGES) {
        return {
          ok: true,
          jobs,
          pages: page + 1,
          partial: stoppedEarly(page + 1, search.totalHits),
        };
      }
    }
    const stopped = stoppedEarly(page, undefined);
    const partial = failures.length ? `${stopped}; ${skippedPages(failures)}` : stopped;
    return { ok: true, jobs, pages: page, partial };
  }
}

function skippedPages(failures: readonly string[]): string {
  const n = failures.length;
  return `${n} search page${n === 1 ? "" : "s"} failed (${failures.at(-1)})`;
}

function stoppedEarly(pages: number, totalHits: number | undefined): string {
  const of = totalHits === undefined ? "" : ` of ${Math.ceil(totalHits / PAGE_SIZE)}`;
  return `stopped after ${pages}${of} search pages`;
}

/** Every job id in the site's sitemap (`sitemap.xml`, or `sitemap_index.xml` and its children);
 *  null when there is none or it can't be read. */
async function readSitemapJobIds(
  baseUrl: string,
  fetcher: Fetcher,
  retry: FeedRetryOptions,
  pastDeadline: () => boolean,
): Promise<Set<string> | null> {
  const host = new URL(baseUrl).hostname;
  const jobPrefix = new URL("job/", baseUrl).href;
  for (const name of ["sitemap.xml", "sitemap_index.xml"]) {
    const top = await fetchText(new URL(name, baseUrl).href, fetcher, retry);
    if (top === undefined) continue;
    const bodies = [top];
    if (/<sitemapindex[\s>]/i.test(top)) {
      bodies.length = 0;
      const children = xmlLocs(top).filter((loc) => {
        try {
          return new URL(loc).hostname === host;
        } catch {
          return false;
        }
      });
      // Too many files to read: a partial id list would hide jobs as "complete", so don't use one.
      if (children.length > MAX_SITEMAP_FILES) return null;
      for (const child of children) {
        if (pastDeadline()) return null; // an incomplete list would look like missing jobs
        const body = await fetchText(child, fetcher, retry);
        if (body === undefined) return null; // an incomplete list would look like missing jobs
        bodies.push(body);
      }
    }
    const ids = new Set<string>();
    for (const body of bodies) {
      for (const loc of xmlLocs(body)) {
        if (!loc.startsWith(jobPrefix)) continue;
        const id = loc.slice(jobPrefix.length).split("/")[0];
        if (id) ids.add(safeDecode(id));
      }
    }
    // A sitemap of landing pages only: the jobs may be in the other file.
    if (ids.size > 0) return ids;
  }
  return null;
}

function xmlLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((m) =>
    (m[1] ?? "").replace(/&amp;/g, "&"),
  );
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function fetchText(
  url: string,
  fetcher: Fetcher,
  retry: FeedRetryOptions,
): Promise<string | undefined> {
  const fetched = await fetchWithRetry(fetcher, url, { headers: PAGE_HEADERS }, retry);
  if (!fetched.ok) return undefined;
  const { statusCode, bodyText } = fetched.res;
  return statusCode >= 200 && statusCode < 300 ? bodyText : undefined;
}

async function fetchDdo<T>(
  url: string,
  fetcher: Fetcher,
  schema: z.ZodType<T>,
  retry: FeedRetryOptions = {},
): Promise<{ ok: true; data: T } | { ok: false; warning: string; status?: number }> {
  const fetched = await fetchWithRetry(fetcher, url, { headers: PAGE_HEADERS }, retry);
  if (!fetched.ok) return fetched;
  const { statusCode, bodyText } = fetched.res;
  if (statusCode < 200 || statusCode >= 300) {
    return { ok: false, warning: `unexpected status ${statusCode}`, status: statusCode };
  }
  const parsed = schema.safeParse(readAssigned(bodyText, DDO_MARKER));
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, warning: "page had no Phenom job data (phApp.ddo)" };
}

/** A job's cached description when its title and location are unchanged (a refresh not yet due
 *  this scan, or skipped by the per-scan cap). */
function staleFor(cached: ReadonlyMap<string, CachedDescription>, job: JobRef): string | undefined {
  const prior = cached.get(job.url);
  return prior?.fingerprint === job.fingerprint ? prior.description : undefined;
}

/** A job's page: the whole job (with its full description), `"gone"` for a closed job (410, or a
 *  page without one), or `undefined` when it can't be read. */
async function fetchJobDetail(
  url: string,
  fetcher: Fetcher,
  retry: FeedRetryOptions,
): Promise<{ job?: PhenomJob; description?: string } | "gone" | undefined> {
  const result = await fetchDdo(url, fetcher, PhenomJobDetail, retry);
  if (!result.ok) return result.status === 404 || result.status === 410 ? "gone" : undefined;
  const job = result.data.jobDetail.data.job;
  if (!job) return "gone";
  const parsed = PhenomJob.safeParse(job);
  const description = job.description?.trim() || undefined;
  return {
    ...(parsed.success ? { job: parsed.data } : {}),
    ...(description ? { description } : {}),
  };
}

/** Without the job page: title, location, the list's teaser and Phenom's extracted skills. Never
 *  cached. */
function fallbackDescription(job: JobRef): string {
  const lines = [job.place ? `${job.title} — ${job.place}` : job.title];
  if (job.descriptionTeaser) lines.push(job.descriptionTeaser);
  if (job.ml_skills?.length) lines.push(`Skills: ${job.ml_skills.join(", ")}`);
  return lines.join("\n");
}

/**
 * Probe a careers page that no host rule recognized: the Phenom site base when it's a Phenom page,
 * else null (including on any fetch failure, so the caller falls back as before).
 */
export async function probePhenomSite(
  careersUrl: string,
  fetcher: Fetcher,
): Promise<string | null> {
  const page = await fetchCareersPage(careersUrl, fetcher);
  return page ? detectPhenomSite(page.html, page.finalUrl) : null;
}
