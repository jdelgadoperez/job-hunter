import type { JobPosting } from "@app/domain/types";
import type { Fetcher } from "@app/net/fetcher";
import pLimit from "p-limit";
import { z } from "zod";
import {
  type CachedDescription,
  type CachedDescriptionEntry,
  descriptionFingerprint,
  planDetailFetches,
} from "../description-cache";
import { makePostingId } from "../posting-id";
import { fetchWithRetry } from "./fetch-feed";
import type { AtsConnector, ConnectorContext, ConnectorResult } from "./types";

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
/**
 * Job pages fetched per site per scan. A first scan of a large site would otherwise send thousands;
 * jobs past the cap use the list's teaser and skills, uncached, and get their page on a later scan.
 */
const MAX_DETAIL_FETCHES = 200;

const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const UA_HEADERS = { "user-agent": DESKTOP_UA };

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
    return base.href.endsWith("/") ? base.href : `${base.href}/`;
  } catch {
    return null;
  }
}

const PhenomJob = z
  .object({
    jobId: z.string().min(1),
    title: z.string().min(1),
    location: z.string().optional(),
    cityStateCountry: z.string().optional(),
    postedDate: z.string().optional(),
    descriptionTeaser: z.string().optional(),
    ml_skills: z.array(z.string()).optional(),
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
            job: z.object({ description: z.string().optional() }).passthrough().optional(),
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

    const listed = await this.listJobs(baseUrl, fetcher);
    if (!listed.ok) return listed;

    const fetchedAt = context.now?.() ?? new Date();
    const byId = new Map<string, JobRef>();
    for (const job of listed.jobs) {
      if (byId.has(job.jobId)) continue;
      const place = job.cityStateCountry ?? job.location;
      byId.set(job.jobId, {
        ...job,
        place,
        url: phenomJobUrl(baseUrl, job),
        fingerprint: descriptionFingerprint({ title: job.title, location: place }),
      });
    }
    const jobs = [...byId.values()];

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
    const toFetch = plan.fetch.slice(0, MAX_DETAIL_FETCHES);
    const descriptions = new Map(plan.reuse.map(({ job, description }) => [job.url, description]));
    const fresh: CachedDescriptionEntry[] = [];
    const limit = pLimit(DETAIL_CONCURRENCY);
    await Promise.all(
      toFetch.map((job) =>
        limit(async () => {
          const description = await fetchDescription(job.url, fetcher);
          if (description !== undefined) {
            fresh.push({ url: job.url, fingerprint: job.fingerprint, description, fetchedAt });
          }
          descriptions.set(
            job.url,
            description ?? staleFor(cached, job) ?? fallbackDescription(job),
          );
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
    return { ok: true, postings, ...(listed.partial ? { partial: listed.partial } : {}) };
  }

  /** Page through the search results. The first page failing is a warning; a later one truncates. */
  private async listJobs(
    baseUrl: string,
    fetcher: Fetcher,
  ): Promise<{ ok: true; jobs: PhenomJob[]; partial?: string } | { ok: false; warning: string }> {
    const jobs: PhenomJob[] = [];
    const seen = new Set<string>();
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const from = page * PAGE_SIZE;
      const url = new URL("search-results", baseUrl);
      url.searchParams.set("from", String(from));
      url.searchParams.set("s", "1");
      const result = await fetchDdo(url.href, fetcher, PhenomSearch);
      if (!result.ok) {
        if (page === 0) return result;
        return {
          ok: true,
          jobs,
          partial: `read ${jobs.length} job${jobs.length === 1 ? "" : "s"}, then ${result.warning}`,
        };
      }

      const search = result.data.eagerLoadRefineSearch;
      let added = 0;
      for (const raw of search.data.jobs) {
        const job = PhenomJob.safeParse(raw);
        if (!job.success || seen.has(job.data.jobId)) continue;
        seen.add(job.data.jobId);
        jobs.push(job.data);
        added += 1;
      }
      // A page with nothing new means the site ignores `from` (or the list ended): stop.
      const done =
        added === 0 ||
        (search.totalHits !== undefined && from + search.data.jobs.length >= search.totalHits);
      if (done) break;
    }
    return { ok: true, jobs };
  }
}

async function fetchDdo<T>(
  url: string,
  fetcher: Fetcher,
  schema: z.ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; warning: string }> {
  const fetched = await fetchWithRetry(fetcher, url, { headers: UA_HEADERS });
  if (!fetched.ok) return fetched;
  const { statusCode, bodyText } = fetched.res;
  if (statusCode < 200 || statusCode >= 300) {
    return { ok: false, warning: `unexpected status ${statusCode}` };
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

/** A job's full description from its page; `undefined` when it can't be read. */
async function fetchDescription(url: string, fetcher: Fetcher): Promise<string | undefined> {
  const result = await fetchDdo(url, fetcher, PhenomJobDetail);
  if (!result.ok) return undefined;
  return result.data.jobDetail.data.job?.description?.trim() || undefined;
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
  const fetched = await fetchWithRetry(
    fetcher,
    careersUrl,
    { headers: UA_HEADERS },
    { delaysMs: [] },
  );
  if (!fetched.ok) return null;
  const { statusCode, bodyText, finalUrl } = fetched.res;
  if (statusCode < 200 || statusCode >= 300) return null;
  return detectPhenomSite(bodyText, finalUrl || careersUrl);
}
