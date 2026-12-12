import type { JobPosting } from "@app/domain/types";
import { errorMessage } from "@app/net/error-message";
import type { Fetcher } from "@app/net/fetcher";
import type { CareersPage } from "../careers-page";
import {
  type CachedDescription,
  type CachedDescriptionEntry,
  planDetailFetches,
} from "../description-cache";
import { makePostingId } from "../posting-id";
import { ALLOW_ALL, IDENTIFYING_USER_AGENT, parseRobots, type RobotsRules } from "../robots";
import { MAX_SITEMAP_FILES, readSitemap, type SitemapEntry } from "../sitemap";
import { type JobPostingData, readJobPostingPage } from "./jsonld";
import type { ConnectorContext, ConnectorResult } from "./types";

/**
 * Reads a careers site that no ATS connector, embedded board or Phenom probe claims, the way search
 * engines do: its sitemap lists the job pages (with `lastmod`), and each job page carries schema.org
 * `JobPosting` data for Google for Jobs. Everything is plain HTTP with an identifying User-Agent.
 *
 * Politeness: robots.txt is read before any other request to the host, and its `Disallow` rules,
 * `Crawl-delay` and `Sitemap` lines are honored. Requests to a site are spaced (at least
 * `DEFAULT_DELAY_MS`) and capped per scan. A 401/403/429/503 or a bot challenge ends the site's crawl
 * with a warning: it is never retried or worked around.
 *
 * Job pages are fetched only when new, when their `lastmod` changed, or when their cached copy is due
 * for a refresh; the rest come from the description cache, which holds the whole mapped posting.
 */

export const SITEMAP_SOURCE = "sitemap";

/** `closed`: the site's robots.txt or a block says not to read it, so nothing else (the browser
 *  render) should read it either. `pagesLeft`: job pages the request cap left for later scans.
 *  `blocked`: the site refused a request partway through the job pages. */
export type SitemapJobsResult =
  | (Extract<ConnectorResult, { ok: true }> & { pagesLeft?: number; blocked?: true })
  | Extract<ConnectorResult, { ok: false }>
  | { ok: false; warning: string; closed: true };

/** The note for job pages a scan's cap left for later scans: routine backlog, not a failure. */
function pagesLeftNote(left: number): string {
  return `${left} job pages left for later scans`;
}

/** Minimum spacing between two requests to one site. */
const DEFAULT_DELAY_MS = 1_000;
/** Job pages fetched per site per scan; the rest wait for later scans. */
const MAX_JOB_PAGES = 50;
/** Requests per site per scan on top of its job pages: robots.txt and sitemaps. */
const OVERHEAD_REQUESTS = 30;
/** Per-site politeness, not a scan limit: a slow `Crawl-delay` lowers the request cap to what fits
 *  in this span of spaced requests, so one slow site can't hold its lane for long. */
const CRAWL_DELAY_SPAN_MS = 3 * 60_000;
/** Job pages in a row without `JobPosting` data, before any has it, that end the crawl. */
const BARREN_LIMIT = 5;
/** Candidate job URLs considered per site (boards list tens of thousands). */
const MAX_CANDIDATES = 5_000;

/** A path segment that names jobs, for sites whose careers page sits at the root. */
const JOB_SEGMENT =
  /(^|[/_.-])(jobs?|careers?|positions?|openings?|vacanc(y|ies)|opportunit(y|ies)|requisitions?|postings?)([/_.-]|$)/i;

const HEADERS = { "user-agent": IDENTIFYING_USER_AGENT };

/** Bodies that are a bot challenge, not the page. */
const CHALLENGE_MARKERS = [
  "cf-chl",
  "challenge-platform",
  "just a moment...",
  "attention required! | cloudflare",
  "captcha",
];

/** Statuses that mean "don't read this site": refused, throttled, or behind a challenge. */
const BLOCKING_STATUSES = new Set([401, 403, 429, 503]);

type Got =
  | { kind: "ok"; body: string }
  | { kind: "gone" }
  | { kind: "failed"; reason: string }
  | { kind: "skipped" };

/** One site's polite request queue: robots rules, spacing and a request cap. */
class SiteSession {
  rules: RobotsRules = ALLOW_ALL;
  /** Why the site stopped answering (a block or challenge); later requests are skipped. */
  blocked: string | undefined;
  capReached = false;
  private requests = 0;
  private lastAt: number | undefined;
  private maxRequests: number;
  private delayMs = DEFAULT_DELAY_MS;

  constructor(
    private readonly host: string,
    private readonly fetcher: Fetcher,
    private readonly sleep: (ms: number) => Promise<void>,
    private readonly clock: () => number,
    /** Requests to the site per scan (robots.txt, sitemaps and job pages together). */
    private readonly requestCap: number,
  ) {
    this.maxRequests = requestCap;
  }

  applyRobots(rules: RobotsRules): void {
    this.rules = rules;
    const crawlDelayMs = (rules.crawlDelaySec ?? 0) * 1_000;
    this.delayMs = Math.max(DEFAULT_DELAY_MS, crawlDelayMs);
    this.maxRequests = Math.min(this.requestCap, Math.floor(CRAWL_DELAY_SPAN_MS / this.delayMs));
  }

  /** Whether `url` is on this site and robots.txt lets us read it. */
  mayRead(url: URL): boolean {
    return url.hostname === this.host && this.rules.isAllowed(`${url.pathname}${url.search}`);
  }

  async get(rawUrl: string): Promise<Got> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return { kind: "skipped" };
    }
    if (this.blocked || !this.mayRead(url)) return { kind: "skipped" };
    if (this.requests >= this.maxRequests) {
      this.capReached = true;
      return { kind: "skipped" };
    }
    if (this.lastAt !== undefined) {
      const wait = this.lastAt + this.delayMs - this.clock();
      if (wait > 0) await this.sleep(wait);
    }
    this.requests += 1;
    this.lastAt = this.clock();
    let res: Awaited<ReturnType<Fetcher["fetch"]>>;
    try {
      res = await this.fetcher.fetch(url.href, { headers: HEADERS });
    } catch (error) {
      return { kind: "failed", reason: errorMessage(error) };
    }
    const body = res.bodyText;
    if (BLOCKING_STATUSES.has(res.statusCode) || isChallenge(body)) {
      this.blocked = BLOCKING_STATUSES.has(res.statusCode)
        ? `answered ${res.statusCode}`
        : "served a bot challenge";
      return { kind: "skipped" };
    }
    if (res.statusCode === 404 || res.statusCode === 410) return { kind: "gone" };
    if (res.statusCode < 200 || res.statusCode >= 300) {
      return { kind: "failed", reason: `unexpected status ${res.statusCode}` };
    }
    // A redirect off the site is not this site's page.
    if (res.finalUrl && hostOf(res.finalUrl) !== this.host) {
      return { kind: "failed", reason: "redirected off the site" };
    }
    return { kind: "ok", body };
  }

  async text(url: string): Promise<string | undefined> {
    const got = await this.get(url);
    return got.kind === "ok" ? got.body : undefined;
  }
}

function isChallenge(body: string): boolean {
  const head = body.slice(0, 20_000).toLowerCase();
  return CHALLENGE_MARKERS.some((marker) => head.includes(marker));
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

/** The directory a careers page sits in: `/careers/` for `/careers` or `/careers/index.html`. */
export function careersScope(careersUrl: URL): string {
  const path = careersUrl.pathname;
  const last = path.slice(path.lastIndexOf("/") + 1);
  const dir = last.includes(".") ? path.slice(0, path.lastIndexOf("/") + 1) : path;
  return dir.endsWith("/") ? dir : `${dir}/`;
}

/**
 * Whether `url` may be one of the careers page's job pages: on its host, under its directory (when
 * that's the site root, a path that names jobs), not the careers page itself, and allowed by robots.
 */
function inScope(url: URL, careers: URL, scope: string, session: SiteSession): boolean {
  if (!session.mayRead(url)) return false;
  if (url.pathname === careers.pathname || `${url.pathname}/` === scope) return false;
  if (!url.pathname.startsWith(scope)) return false;
  return scope !== "/" || JOB_SEGMENT.test(url.pathname);
}

type Candidate = { url: string; fingerprint: string };

/** A sitemap entry's cache fingerprint: its `lastmod` (none: refreshed on the cache's age alone). */
function fingerprintOf(entry: SitemapEntry): string {
  return `sitemap\u0000${entry.lastmod ?? ""}`;
}

/** Cached job pages hold the whole mapped posting (or that the page had none), versioned. */
const CACHE_PREFIX = "job-hunter:jobposting:v1:";

type CachedPage = { none: true } | JobPostingData;

export function encodeCachedPage(page: CachedPage): string {
  return `${CACHE_PREFIX}${JSON.stringify(page)}`;
}

export function decodeCachedPage(description: string): CachedPage | undefined {
  if (!description.startsWith(CACHE_PREFIX)) return undefined;
  try {
    const raw = JSON.parse(description.slice(CACHE_PREFIX.length)) as Record<string, unknown>;
    if (raw.none === true) return { none: true };
    if (typeof raw.title !== "string" || typeof raw.description !== "string") return undefined;
    const date = (value: unknown) => {
      if (typeof value !== "string") return undefined;
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? undefined : parsed;
    };
    const text = (value: unknown) => (typeof value === "string" ? value : undefined);
    const postedAt = date(raw.postedAt);
    const validThrough = date(raw.validThrough);
    const organization = text(raw.organization);
    const location = text(raw.location);
    const identifier = text(raw.identifier);
    return {
      title: raw.title,
      description: raw.description,
      ...(organization ? { organization } : {}),
      ...(location ? { location } : {}),
      ...(typeof raw.remote === "boolean" ? { remote: raw.remote } : {}),
      ...(postedAt ? { postedAt } : {}),
      ...(validThrough ? { validThrough } : {}),
      ...(identifier ? { identifier } : {}),
    };
  } catch {
    return undefined;
  }
}

export type SitemapJobsOptions = {
  /** Waits between requests (tests pass a fake). */
  sleep?: (ms: number) => Promise<void>;
  /** Clock for request spacing (default `Date.now`). */
  clock?: () => number;
};

/**
 * How to read one site beyond the defaults: what a field pack's job board sets (see
 * `feed/pack-boards.ts`). A careers page read during discovery passes none of these.
 */
export type SiteReadOptions = {
  /** The site's job sitemaps. When given, only these are read: not robots.txt's `Sitemap:` lines,
   *  the usual names or the page's links. */
  sitemaps?: readonly string[];
  /** Keeps only the job URLs this accepts, before any cap applies (a board's role pre-filter). */
  acceptUrl?: (url: URL) => boolean;
  /** Job pages fetched per scan (default 50); the request cap grows with it. */
  maxJobPages?: number;
  /** The `source` stamped on the postings (default `"sitemap"`). */
  source?: string;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class SitemapJobsConnector {
  readonly source = SITEMAP_SOURCE;

  constructor(private readonly options: SitemapJobsOptions = {}) {}

  /**
   * Read a careers site's job pages. `page` is the careers page discovery already fetched (its HTML
   * supplies job links when the site has no usable sitemap). Never throws.
   */
  async fetchPostings(
    page: CareersPage,
    fetcher: Fetcher,
    context: ConnectorContext = {},
    read: SiteReadOptions = {},
  ): Promise<SitemapJobsResult> {
    let careers: URL;
    try {
      careers = new URL(page.finalUrl);
    } catch {
      return { ok: false, warning: `unrecognized careers page URL: ${page.finalUrl}` };
    }
    const host = careers.hostname;
    const session = new SiteSession(
      host,
      fetcher,
      this.options.sleep ?? defaultSleep,
      this.options.clock ?? Date.now,
      (read.maxJobPages ?? MAX_JOB_PAGES) + OVERHEAD_REQUESTS,
    );

    // robots.txt comes first, before any other request to the host.
    const robots = await readRobots(session, careers.origin);
    if (!robots.ok) return robots;
    session.applyRobots(robots.rules);
    if (!session.mayRead(careers)) {
      return {
        ok: false,
        warning: "robots.txt disallows the careers page; not read",
        closed: true,
      };
    }

    const scope = careersScope(careers);
    const accept = (url: URL) =>
      inScope(url, careers, scope, session) && (read.acceptUrl?.(url) ?? true);
    const fromSitemap = await this.sitemapCandidates(
      session,
      careers,
      robots.rules,
      accept,
      read.sitemaps ?? [],
    );
    if (session.blocked)
      return { ok: false, warning: `site ${session.blocked}; not read`, closed: true };
    // A named job sitemap that couldn't be read leaves the list unknown, not empty.
    if (!fromSitemap && read.sitemaps?.length) {
      return { ok: false, warning: "job sitemap couldn't be read" };
    }
    const candidates = fromSitemap ?? linkCandidates(page, careers, accept);
    if (candidates.length === 0) return { ok: true, postings: [] };

    const fetchedAt = context.now?.() ?? new Date();
    const cache = context.descriptionCache;
    let cached = new Map<string, CachedDescription>();
    if (cache) {
      try {
        cached = await cache.getDescriptions(candidates.map((c) => c.url));
      } catch {
        cached = new Map();
      }
    }
    const plan = planDetailFetches(candidates, cached, fetchedAt);
    const pages = new Map<string, CachedPage>();
    for (const { job } of plan.reuse) {
      const decoded = decodeCachedPage(cached.get(job.url)?.description ?? "");
      if (decoded) pages.set(job.url, decoded);
    }

    const fresh: CachedDescriptionEntry[] = [];
    // Postings known from earlier scans count as found: the site does carry JobPosting data.
    let found = [...pages.values()].filter((p) => !("none" in p)).length;
    let barren = 0;
    let fetched = 0;
    let noJobPosting = false;
    for (const job of plan.fetch) {
      if (fetched >= (read.maxJobPages ?? MAX_JOB_PAGES)) {
        session.capReached = true;
        break;
      }
      // A site whose job pages carry no JobPosting data isn't one this connector can read.
      if (found === 0 && barren >= BARREN_LIMIT) {
        noJobPosting = true;
        break;
      }
      const got = await session.get(job.url);
      if (got.kind === "skipped") {
        if (session.blocked || session.capReached) break;
        continue;
      }
      fetched += 1;
      if (got.kind === "failed") continue;
      // A removed page (404/410) is cached as "no posting", so its old copy never stands in for it,
      // this scan or a later one that stops before refetching it.
      const data = got.kind === "ok" ? readJobPostingPage(got.body) : undefined;
      const entry: CachedPage = data ?? { none: true };
      if (data) found += 1;
      else if (got.kind === "ok") barren += 1;
      pages.set(job.url, entry);
      fresh.push({
        url: job.url,
        fingerprint: job.fingerprint,
        description: encodeCachedPage(entry),
        fetchedAt,
      });
    }
    // Jobs left unfetched (request cap or block) keep their cached copy when they have one.
    for (const job of plan.fetch) {
      if (pages.has(job.url)) continue;
      const decoded = decodeCachedPage(cached.get(job.url)?.description ?? "");
      if (decoded) pages.set(job.url, decoded);
    }
    if (cache && fresh.length > 0) {
      try {
        await cache.putDescriptions(fresh);
      } catch {
        // Best-effort: the next scan refetches.
      }
    }

    const postings: JobPosting[] = [];
    for (const { url } of candidates) {
      const data = pages.get(url);
      if (!data || "none" in data) continue;
      // A closed posting isn't posted; its page lingering doesn't make it open.
      if (data.validThrough && data.validThrough.getTime() < fetchedAt.getTime()) continue;
      postings.push(
        toPosting(data, url, host, context.companyName, fetchedAt, read.source ?? SITEMAP_SOURCE),
      );
    }

    if (noJobPosting && postings.length === 0) {
      return { ok: true, postings, partial: "job pages carry no JobPosting data" };
    }
    const left = plan.fetch.length - fetched;
    const partial = joinPartial(
      session.blocked ? `site ${session.blocked}; stopped reading job pages` : undefined,
      session.capReached && left > 0 ? pagesLeftNote(left) : undefined,
    );
    return {
      ok: true,
      postings,
      ...(partial ? { partial } : {}),
      ...(session.capReached && left > 0 ? { pagesLeft: left } : {}),
      ...(session.blocked ? { blocked: true as const } : {}),
    };
  }

  /** Job URLs from the site's sitemap: only the caller's named ones if any, else robots
   *  `Sitemap:` lines, then the two usual names. Null when no sitemap lists any. */
  private async sitemapCandidates(
    session: SiteSession,
    careers: URL,
    rules: RobotsRules,
    accept: (url: URL) => boolean,
    named: readonly string[],
  ): Promise<Candidate[] | null> {
    // Named sitemaps are the site's job list: read only those. Otherwise robots.txt's, then the
    // usual names.
    const onHost = (url: string) => hostOf(url) === careers.hostname;
    const urls =
      named.length > 0
        ? [...new Set(named.filter(onHost))]
        : [
            ...new Set([
              ...rules.sitemaps.filter(onHost),
              `${careers.origin}/sitemap.xml`,
              `${careers.origin}/sitemap_index.xml`,
            ]),
          ];
    for (const url of urls) {
      const read = await readSitemap(url, {
        fetchText: (child) => session.text(child),
        pickChildren: preferJobSitemaps,
        shouldStop: () => Boolean(session.blocked),
      });
      if (session.blocked) return null;
      if (!read.ok) continue;
      const seen = new Set<string>();
      const candidates: Candidate[] = [];
      for (const entry of read.entries) {
        const url = parseUrl(entry.loc);
        if (!url || seen.has(url.href) || !accept(url)) continue;
        seen.add(url.href);
        candidates.push({ url: url.href, fingerprint: fingerprintOf(entry) });
        if (candidates.length >= MAX_CANDIDATES) break;
      }
      // A named sitemap that lists jobs is the answer even when none of them are wanted. One that
      // lists nothing (an HTML page served in its place, say) wasn't really read.
      if (candidates.length > 0 || (named.length > 0 && read.entries.length > 0)) return candidates;
    }
    return null;
  }
}

/** An index with too many children to read: keep the ones whose name says they list jobs. */
function preferJobSitemaps(children: SitemapEntry[]): SitemapEntry[] {
  if (children.length <= MAX_SITEMAP_FILES) return children;
  const jobs = children.filter(({ loc }) => JOB_SEGMENT.test(parseUrl(loc)?.pathname ?? ""));
  return jobs.length > 0 ? jobs : children;
}

/** A URL without its fragment or empty query params (sitemaps often carry blank tracking params,
 *  e.g. `?ccuid=&gh_src=`), so one job keeps one URL and one posting id. */
function parseUrl(raw: string, base?: string): URL | undefined {
  try {
    const url = new URL(raw, base);
    url.hash = "";
    for (const [key, value] of [...url.searchParams]) {
      if (value === "") url.searchParams.delete(key, value);
    }
    if (url.searchParams.size === 0) url.search = "";
    return url;
  } catch {
    return undefined;
  }
}

/** With no sitemap, the careers page's own links to job pages on the site. */
function linkCandidates(
  page: CareersPage,
  careers: URL,
  accept: (url: URL) => boolean,
): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const match of page.html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"'#][^"']*)["']/gi)) {
    const url = parseUrl((match[1] ?? "").replace(/&amp;/g, "&"), careers.href);
    if (!url || !/^https?:$/.test(url.protocol) || seen.has(url.href)) continue;
    if (!accept(url)) continue;
    seen.add(url.href);
    out.push({ url: url.href, fingerprint: fingerprintOf({ loc: url.href }) });
    if (out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

/** Notes joined into one `partial`, or undefined when there are none. */
function joinPartial(...notes: (string | undefined)[]): string | undefined {
  const present = notes.filter((note): note is string => Boolean(note));
  return present.length > 0 ? present.join("; ") : undefined;
}

type RobotsRead = { ok: true; rules: RobotsRules } | Extract<SitemapJobsResult, { ok: false }>;

/** RFC 9309: a missing file (404/410 and other 4xx) allows everything; a block, a challenge or an
 *  unreachable file means the site isn't read. */
async function readRobots(session: SiteSession, origin: string): Promise<RobotsRead> {
  const got = await session.get(`${origin}/robots.txt`);
  if (got.kind === "ok") return { ok: true, rules: parseRobots(got.body) };
  if (got.kind === "gone") return { ok: true, rules: ALLOW_ALL };
  if (session.blocked)
    return { ok: false, warning: `robots.txt ${session.blocked}; site not read`, closed: true };
  const reason = got.kind === "failed" ? got.reason : "skipped";
  // Other 4xx statuses mean there's no robots.txt to honor.
  if (/^unexpected status 4\d\d$/.test(reason)) return { ok: true, rules: ALLOW_ALL };
  return {
    ok: false,
    warning: `robots.txt unreachable (${reason}); site not read`,
    closed: true,
  };
}

function toPosting(
  data: JobPostingData,
  url: string,
  host: string,
  companyName: string | undefined,
  fetchedAt: Date,
  source: string,
): JobPosting {
  return {
    // The id hashes the host, not the display name, so renaming a company keeps its postings.
    id: makePostingId({ source: SITEMAP_SOURCE, title: data.title, url }),
    company: companyName?.trim() || data.organization || host,
    title: data.title,
    url,
    source,
    description:
      data.description || (data.location ? `${data.title} — ${data.location}` : data.title),
    ...(data.location ? { location: data.location } : {}),
    ...(data.remote !== undefined ? { remote: data.remote } : {}),
    ...(data.postedAt ? { postedAt: data.postedAt } : {}),
    fetchedAt,
  };
}
