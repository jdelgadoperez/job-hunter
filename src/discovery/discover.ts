import { hostnameOf, normalizeCareersUrl } from "@app/domain/normalize";
import { descriptionText } from "@app/domain/plain-text";
import type { ScanProgressEvent } from "@app/domain/scan-progress";
import type { JobPosting, Warning } from "@app/domain/types";
import type { SettingsReader } from "@app/matching/resolve-settings";
import { errorMessage } from "@app/net/error-message";
import type { Fetcher } from "@app/net/fetcher";
import { withTimeout } from "@app/net/with-timeout";
import pLimit from "p-limit";
import { readCareersPage } from "./careers-page";
import { makeCompanyId } from "./company-id";
import { BrowserConnector, type PageRenderer } from "./connectors/browser";
import { detectPhenomSite } from "./connectors/phenom";
import { phenomConnector } from "./connectors/registry";
import { SitemapJobsConnector, type SitemapJobsResult } from "./connectors/sitemap-jobs";
import type { ConnectorContext, ConnectorResult } from "./connectors/types";
import type { DescriptionCache } from "./description-cache";
import { boardAt, boardKey, type PageBoard, resolvePageBoard } from "./embedded-board";
import { asksToBackOff, type PacingOptions, type PageRefusal, PoliteSites } from "./polite-site";
import { type ResolvedAts, resolveAts } from "./resolve-ats";
import type { SharedViewReader } from "./sources/airtable";
import { LEAD_SOURCES } from "./sources/registry";
import type { CompanyLead, LeadSource, LeadSourceResult } from "./sources/types";
import { isUnscrapableHost } from "./unscrapable";

export type DiscoverDeps = {
  fetcher: Fetcher;
  renderer: PageRenderer;
  /** Reads the stillhiring Airtable shared view (production: Playwright). */
  sharedViewReader: SharedViewReader;
  /** The Airtable shared-view URL. */
  shareUrl: string;
  /** User-tracked companies, merged with the Airtable directory. */
  trackedCompanies?: { careersUrl: string; name?: string }[];
  /** Optional live progress callback (directory read, per-company visits). */
  onProgress?: (event: ScanProgressEvent) => void;
  concurrency?: number;
  delayMs?: number;
  /** Settings reader for key-gated lead sources (threaded to each source). */
  settings: SettingsReader;
  /** Lead sources to run; defaults to the production registry. Injected for tests. */
  sources?: LeadSource[];
  /** Cached job descriptions, so boards without descriptions in their list feed (Workday) only fetch
   *  details for new, changed, or due-for-refresh jobs. Backed by the scan's store. */
  descriptionCache?: DescriptionCache;
  /** Normalized careers URLs to exclude from the retry pass (still attempted on the main pass). */
  skipRetryFor?: Set<string>;
  /** The scan's careers sites (robots.txt, spacing, blocks), shared with its liveness re-checks. */
  politeSites?: PoliteSites;
  /** How `politeSites` waits between requests to a site when it isn't given (tests pass a fake). */
  pacing?: PacingOptions;
  /** Normalized careers URLs to skip among DIRECTORY leads (an incremental scan's fresh companies).
   *  Tracked companies are never skipped. */
  skipCareersUrls?: Set<string>;
};

export type DiscoverResult = {
  postings: JobPosting[];
  warnings: Warning[];
  /** The merged, de-duplicated company list this run scanned (directory + tracked). */
  companies: CompanyLead[];
  /** Companies on hosts we don't scrape (LinkedIn/Indeed/…), surfaced for manual review. */
  skipped: CompanyLead[];
  /** Company ids (`makeCompanyId`) whose whole job list was read this run: the read succeeded, wasn't
   *  cut short, and (for a rendered careers page) found at least one job. A live posting of one of
   *  these companies that this run didn't see is no longer listed, so it can be expired. */
  completeCompanyIds: Set<string>;
  /** Lead sources that couldn't be read this run (the directory was down), by name. */
  failedLeadSources: string[];
};

const DEFAULT_CONCURRENCY = 4;
const DEFAULT_DELAY_MS = 250;
/** Lanes that get a tighter cap than `concurrency`: Workday rate-limits by client IP across every
 *  tenant, and browser renders are slow and heavy. */
const TIGHT_LANE_CAP = 2;
const TIGHT_LANES = new Set(["workday", "browser"]);
/** Cap for the post-crawl browser teardown. Closing the shared headless browser should be near-
 *  instant; if it ever hangs, this bounds the wait to a few seconds (then degrades to a warning)
 *  instead of a silent stall that runs the run's clock down to the job timeout. */
const DISPOSE_TIMEOUT_MS = 15_000;

type Lane = {
  limit: ReturnType<typeof pLimit>;
  /** Spaces lead starts by `delayMs`. */
  waitTurn: () => Promise<void>;
};

/** Which crawl lane a lead runs in: its ATS connector's source, else the browser fallback. Hosts we
 *  don't scrape get their own lane, so their instant skips don't queue behind real renders. */
export function laneKey(careersUrl: string): string {
  const source = resolveAts(careersUrl)?.connector.source;
  if (source) return source;
  return isUnscrapableHost(careersUrl) ? "unscrapable" : "browser";
}

/** The warning for a careers page where no reader found a posting. */
export function noPostingsNote(why: string | undefined): string {
  const base =
    "no postings found: no supported job board, sitemap job pages or JobPosting data on the careers page";
  return why ? `${base} (${why})` : base;
}

/** The warning for an employer on a curated list whose board answered with no postings. */
export function emptyBoardNote(careersUrl: string): string {
  return `the board listed 0 postings; the employer may have moved to another one (${careersUrl})`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Build the company lead list by fanning out over all registered lead sources plus user-tracked
 * companies, merged and de-duplicated by normalized careers URL. Sources run in registry order so
 * first-wins dedup is deterministic. Any source failure degrades to a `Warning` — never throws.
 */
async function collectLeads(
  deps: DiscoverDeps,
): Promise<{ leads: CompanyLead[]; warnings: Warning[]; failedSources: string[] }> {
  const warnings: Warning[] = [];
  const failedSources: string[] = [];
  const sources = deps.sources ?? LEAD_SOURCES;

  const sourceDeps = {
    fetcher: deps.fetcher,
    settings: deps.settings,
    sharedViewReader: deps.sharedViewReader,
    shareUrl: deps.shareUrl,
  };

  const sourceLeads: CompanyLead[] = [];
  // Sources run in registry order so first-wins dedup is deterministic. Each degrades to warnings.
  const results = await Promise.all(
    sources.map((source) =>
      source.fetch(sourceDeps).catch(
        (error): LeadSourceResult => ({
          leads: [],
          warnings: [{ source: source.name, message: errorMessage(error) }],
          failed: true,
        }),
      ),
    ),
  );
  results.forEach((result, i) => {
    sourceLeads.push(...result.leads);
    warnings.push(...result.warnings);
    const source = sources[i];
    if (result.failed && source) failedSources.push(source.name);
  });

  const trackedLeads: CompanyLead[] = (deps.trackedCompanies ?? []).map((tracked) => ({
    company: tracked.name ?? hostnameOf(tracked.careersUrl),
    careersUrl: tracked.careersUrl,
    categories: [],
  }));

  // An incremental scan skips directory companies crawled recently. Applied to SOURCE leads only —
  // tracked companies are always crawled (a user who just added one expects it scanned now).
  const skip = deps.skipCareersUrls;
  const keptSourceLeads = skip
    ? sourceLeads.filter((lead) => !skip.has(normalizeCareersUrl(lead.careersUrl)))
    : sourceLeads;

  const byUrl = new Map<string, CompanyLead>();
  for (const lead of [...keptSourceLeads, ...trackedLeads]) {
    const key = normalizeCareersUrl(lead.careersUrl);
    const first = byUrl.get(key);
    if (!first) {
      byUrl.set(key, lead);
    } else if (lead.expectsPostings) {
      // The first lead wins, but a curated list's expectation holds whichever source came first.
      byUrl.set(key, { ...first, expectsPostings: true });
    }
  }

  return { leads: [...byUrl.values()], warnings, failedSources };
}

/**
 * Network-bound entry point: discover companies (Airtable directory + tracked), then resolve and
 * fetch each one's postings (ATS connector when recognized, browser fallback otherwise).
 * Politeness is enforced per lane (board type) by a concurrency cap and an inter-request delay,
 * both injectable; Workday and browser lanes are capped tighter.
 * Connector failures (and any thrown error) become `Warning`s and never abort the run — discovery
 * always returns partial results.
 */
export async function discover(deps: DiscoverDeps): Promise<DiscoverResult> {
  const { fetcher, renderer } = deps;
  // Floor the cap at 1: `?? DEFAULT` keeps a literal 0, and pLimit(0) throws.
  const concurrency = Math.max(1, deps.concurrency ?? DEFAULT_CONCURRENCY);
  const delayMs = deps.delayMs ?? DEFAULT_DELAY_MS;

  deps.onProgress?.({ kind: "directory" });
  const { leads, warnings, failedSources } = await collectLeads(deps);
  deps.onProgress?.({ kind: "leads", total: leads.length });

  const browser = new BrowserConnector();
  const sites = deps.politeSites ?? new PoliteSites(fetcher, deps.pacing);
  const sitemapJobs = new SitemapJobsConnector();
  const byId = new Map<string, JobPosting>();
  let started = 0;

  // Space request *starts* by delayMs without holding a concurrency slot during the
  // wait, so the cap bounds in-flight requests rather than serializing the dead time.
  const makeLane = (cap: number): Lane => {
    let gate = Promise.resolve();
    return {
      limit: pLimit(cap),
      waitTurn: () => {
        gate = gate.then(async () => {
          if (delayMs > 0) await sleep(delayMs);
        });
        return gate;
      },
    };
  };

  // Leads crawl in parallel lanes, one per board type (each ATS, the browser fallback), each with
  // its own concurrency cap and politeness gate. Different board types hit different hosts, so they
  // can run side by side, and a slow or throttled lane (Workday, browser renders) never holds slots
  // the fast JSON feeds could use.
  const lanes = new Map<string, Lane>();
  const laneByKey = (key: string): Lane => {
    let lane = lanes.get(key);
    if (!lane) {
      lane = makeLane(TIGHT_LANES.has(key) ? Math.min(concurrency, TIGHT_LANE_CAP) : concurrency);
      lanes.set(key, lane);
    }
    return lane;
  };
  const laneFor = (lead: CompanyLead): Lane => laneByKey(laneKey(lead.careersUrl));

  // Boards some lead lists directly. A careers page embedding one of them is left to that lead, so
  // the board is crawled once and its jobs stay filed under the lead that lists it.
  const listedBoards = new Set(
    leads.flatMap((lead) => {
      const board = boardAt(lead.careersUrl) ?? resolveAts(lead.careersUrl);
      return board ? [boardKey(board)] : [];
    }),
  );

  // Several directory leads can lead to one Phenom site (a subsidiary's careers page that is a
  // filtered view of its parent's site). Each site is crawled once per pass: the first lead to reach
  // it starts the crawl and the others await the same result, failure included. Before the retry
  // pass, failed crawls are dropped so the site is crawled again; successful ones are kept. Whoever
  // ran the crawl, the site's jobs (and its partial-list warning) are filed under one owner after
  // both passes: the last lead in directory order that got them, so timing doesn't decide it.
  type PhenomSite = {
    crawl?: Promise<ConnectorResult>;
    leads: Set<CompanyLead>;
    postingIds: Set<string>;
    partial: string | undefined;
  };
  const phenomSites = new Map<string, PhenomSite>();
  const crawlPhenomSite = async (rawBase: string, lead: CompanyLead): Promise<ConnectorResult> => {
    const href = new URL(rawBase).href;
    const base = href.endsWith("/") ? href : `${href}/`;
    let site = phenomSites.get(base);
    if (!site) {
      site = { leads: new Set(), postingIds: new Set(), partial: undefined };
      phenomSites.set(base, site);
    }
    site.crawl ??= phenomConnector
      .fetchPostings(base, fetcher, {
        companyName: lead.company,
        ...(deps.descriptionCache ? { descriptionCache: deps.descriptionCache } : {}),
      })
      .catch((error): ConnectorResult => ({ ok: false, warning: errorMessage(error) }));
    const result = await site.crawl;
    if (!result.ok) return result;
    site.leads.add(lead);
    for (const posting of result.postings) site.postingIds.add(posting.id);
    site.partial = result.partial;
    const { partial: _reportedOnce, ...shared } = result;
    return shared;
  };

  const connectorContext = (lead: CompanyLead): ConnectorContext => ({
    companyName: lead.company,
    ...(deps.descriptionCache ? { descriptionCache: deps.descriptionCache } : {}),
  });

  const crawlBoard = (resolved: ResolvedAts, lead: CompanyLead): Promise<ConnectorResult> => {
    if (resolved.connector === phenomConnector) return crawlPhenomSite(resolved.boardToken, lead);
    return resolved.connector.fetchPostings(resolved.boardToken, fetcher, connectorContext(lead));
  };

  const fetchLead = async (lead: CompanyLead): Promise<ConnectorResult> => {
    const resolved = resolveAts(lead.careersUrl);
    if (resolved) return crawlBoard(resolved, lead);
    // Hosts we don't scrape (LinkedIn/Indeed/…) would just be a ~30s headless timeout returning
    // nothing — skip the render; they're surfaced for manual review via `skipped`.
    if (isUnscrapableHost(lead.careersUrl)) {
      return { ok: true, postings: [] };
    }
    // robots.txt comes before anything else on the employer's own domain, and may close the page.
    const careersUrl = new URL(lead.careersUrl);
    const site = sites.at(careersUrl);
    const refusal = await site.pageRefusal(careersUrl);
    if (refusal) return refused(refusal);
    // Then one plain GET before the much heavier render: the page may be a Phenom site, redirect
    // onto a board we read, or embed exactly one.
    const { page, statusCode, finalUrl } = await readCareersPage(lead.careersUrl, site.spaced());
    // Asked to back off: rendering would be one more request. A 401 or 403 may refuse only plain
    // HTTP, so those still get the render below.
    if (statusCode !== undefined && asksToBackOff(statusCode)) {
      for (const asked of [site, sites.at(new URL(finalUrl))]) asked.stop(statusCode);
      return notRead(`careers page answered ${statusCode}; not read`);
    }
    // What the sitemap reader found or why it stopped, kept for when the render finds nothing too.
    let sitemap: SitemapJobsResult | undefined;
    if (page) {
      const phenomBase = detectPhenomSite(page.html, page.finalUrl);
      if (phenomBase) return crawlPhenomSite(phenomBase, lead);
      const board = resolvePageBoard(page.finalUrl, page.html);
      if (board) return crawlPageBoard(board, lead, page.finalUrl);
      // No connector claims the page: read the site's sitemap and job pages' JobPosting data.
      sitemap = await sitemapJobs
        .fetchPostings(page, fetcher, { ...connectorContext(lead), sites })
        .catch((error): SitemapJobsResult => ({ ok: false, warning: errorMessage(error) }));
      if (sitemap.ok && sitemap.postings.length > 0) return sitemap;
      // robots.txt or a block closes the site to us: rendering it instead would work around that.
      if (!sitemap.ok && "closed" in sitemap) {
        const { warning: reason, unreachable } = sitemap;
        return refused({ reason, ...(unreachable ? { unreachable } : {}) });
      }
      if (sitemap.ok && sitemap.blocked) return notRead(sitemap.partial);
    }
    const rendered = await renderPage(lead, finalUrl);
    if (!rendered.ok) return refused(rendered.refusal);
    const { postings } = rendered;
    if (postings.length > 0) return { ok: true, postings };
    // Nothing anywhere: say so rather than fail silently (not as a failure, so it isn't retried).
    const why = !sitemap ? undefined : sitemap.ok ? sitemap.partial : sitemap.warning;
    return { ok: true, postings, partial: noPostingsNote(why) };
  };

  /** A careers page we were told not to read: a warning, never a failure (so it isn't retried) and
   *  never a complete read (so nothing of the company's expires for it). */
  const notRead = (why: string | undefined): ConnectorResult => ({
    ok: true,
    postings: [],
    partial: noPostingsNote(why),
  });

  /** A robots.txt we couldn't reach is a failure, retried and counted like any other; the site's own
   *  answer isn't. */
  const refused = ({ reason, unreachable }: PageRefusal): ConnectorResult =>
    unreachable ? { ok: false, warning: reason } : notRead(reason);

  /** Render a careers page, unless the site it was answered from (`finalUrl`) says not to. */
  const renderPage = async (
    lead: CompanyLead,
    finalUrl: string,
  ): Promise<{ ok: true; postings: JobPosting[] } | { ok: false; refusal: PageRefusal }> => {
    const answeredAt = new URL(finalUrl);
    const refusal = await sites.at(answeredAt).pageRefusal(answeredAt);
    if (refusal) return { ok: false, refusal };
    return {
      ok: true,
      postings: await browser.fetchPostings(lead.careersUrl, lead.company, renderer),
    };
  };

  // A board found through a careers page. It runs under its own platform's concurrency cap, so
  // Workday's cap holds however the board was reached. It skips that lane's start spacing: every
  // lead queued its turn up front, so waiting for one here would hold this browser-lane slot until
  // the whole lane had started.
  const crawlPageBoard = async (
    board: PageBoard,
    lead: CompanyLead,
    finalUrl: string,
  ): Promise<ConnectorResult> => {
    if (board.connector === phenomConnector) return crawlPhenomSite(board.boardToken, lead);
    // A board another lead lists is crawled by that lead; an embed of it only adds the render below.
    const listed = board.signal === "embed" && listedBoards.has(boardKey(board));
    const result: ConnectorResult = listed
      ? { ok: true, postings: [] }
      : await laneByKey(board.connector.source).limit(() => crawlBoard(board, lead));
    // A redirect means the page is the board. An embed is a reading of the page, so when its board
    // fails or is empty the page is still rendered, as before.
    if (board.signal === "redirect" || (result.ok && result.postings.length > 0)) return result;
    const rendered = await renderPage(lead, finalUrl);
    if (!rendered.ok) return result.ok ? refused(rendered.refusal) : result;
    const { postings } = rendered;
    if (result.ok) return { ok: true, postings };
    // The render found what the board couldn't: keep the board's failure visible as a warning.
    if (postings.length > 0) {
      const partial = `embedded ${board.connector.source} board failed: ${result.warning}`;
      return { ok: true, postings, partial };
    }
    return result;
  };

  const failed: { lead: CompanyLead; result: Extract<ConnectorResult, { ok: false }> }[] = [];
  // Leads whose whole job list was read (see `DiscoverResult.completeCompanyIds`). Only an ATS
  // board's own list counts, even when it answered with no jobs. A rendered careers page never does:
  // it may show only the first jobs ("load more", paging) or have failed to render quietly. A
  // careers-page lead counts when its page led to a board (a redirect, an embed, a Phenom site) and
  // that board's list is what came back: non-empty, with no rendered postings in it.
  const completeCompanyIds = new Set<string>();
  const noteRead = (lead: CompanyLead, result: Extract<ConnectorResult, { ok: true }>) => {
    if (result.partial) return;
    const lane = laneKey(lead.careersUrl);
    if (lane === "browser" || lane === "unscrapable") {
      const boardRead =
        result.postings.length > 0 && result.postings.every((p) => p.source !== "browser");
      if (!boardRead) return;
    }
    completeCompanyIds.add(makeCompanyId(lead.careersUrl));
  };
  // A shared Phenom site reports its cut-short read once, under its owner, not on each lead's result.
  const cutShortPhenom = (lead: CompanyLead) =>
    [...phenomSites.values()].some((site) => site.partial && site.leads.has(lead));
  /** Take in a lead's postings and its warnings (main pass and retry pass alike). */
  const acceptResult = (lead: CompanyLead, result: Extract<ConnectorResult, { ok: true }>) => {
    if (result.partial) {
      warnings.push({ source: lead.company, message: result.partial });
    } else if (lead.expectsPostings && result.postings.length === 0 && !cutShortPhenom(lead)) {
      // No careersUrl on the warning: that marks a failed company, and this read succeeded.
      warnings.push({ source: lead.company, message: emptyBoardNote(lead.careersUrl) });
    }
    // One warning per company, however many of its descriptions are missing. It isn't `partial`:
    // every job was listed, so the read still counts as complete.
    const unread = result.postings.filter((p) => p.descriptionUnread).length;
    if (unread > 0) {
      warnings.push({
        source: lead.company,
        message: `${unread} of ${result.postings.length} jobs had no readable description`,
      });
    }
    noteRead(lead, result);
    const companyId = makeCompanyId(lead.careersUrl);
    for (const posting of result.postings) {
      // Another lead may already have read the text this one couldn't: keep that.
      const earlier = posting.descriptionUnread ? byId.get(posting.id) : undefined;
      const read =
        earlier && !earlier.descriptionUnread
          ? { description: earlier.description, descriptionUnread: undefined }
          : {};
      byId.set(posting.id, { ...posting, ...read, companyId });
    }
  };
  try {
    const collected = await Promise.all(
      leads.map(async (lead): Promise<{ lead: CompanyLead; result: ConnectorResult }> => {
        const lane = laneFor(lead);
        await lane.waitTurn();
        return lane.limit(async (): Promise<{ lead: CompanyLead; result: ConnectorResult }> => {
          started += 1;
          deps.onProgress?.({
            kind: "company",
            name: lead.company,
            // Same-named employers can appear under several distinct boards; the host disambiguates
            // them in the progress line (e.g. "LawnStarter (boards.greenhouse.io)").
            host: hostnameOf(lead.careersUrl),
            index: started,
            total: leads.length,
          });
          try {
            return { lead, result: await fetchLead(lead) };
          } catch (error) {
            return { lead, result: { ok: false, warning: errorMessage(error) } };
          }
        });
      }),
    );

    for (const { lead, result } of collected) {
      if (!result.ok) {
        failed.push({ lead, result });
        continue;
      }
      acceptResult(lead, result);
    }

    // Retry the failed leads once, unless a lead is explicitly skip-listed. Unlike the main pass, the
    // retry pass emits progress too, so a long retry over hundreds of failures is visible in the logs
    // rather than a silent stall.
    const skipRetryFor = deps.skipRetryFor ?? new Set<string>();
    const toRetry = failed.filter(
      ({ lead }) => !skipRetryFor.has(normalizeCareersUrl(lead.careersUrl)),
    );
    // Failed Phenom crawls are dropped so the retry pass crawls those sites again.
    for (const site of phenomSites.values()) {
      if (site.leads.size === 0) delete site.crawl;
    }
    // So is a robots.txt that couldn't be reached.
    await sites.forgetUnreachable();
    let retryStarted = 0;
    const retried = await Promise.all(
      toRetry.map(async ({ lead }): Promise<{ lead: CompanyLead; result: ConnectorResult }> => {
        const lane = laneFor(lead);
        await lane.waitTurn();
        return lane.limit(async (): Promise<{ lead: CompanyLead; result: ConnectorResult }> => {
          retryStarted += 1;
          deps.onProgress?.({
            kind: "company",
            name: lead.company,
            host: hostnameOf(lead.careersUrl),
            index: retryStarted,
            total: toRetry.length,
          });
          try {
            return { lead, result: await fetchLead(lead) };
          } catch (error) {
            return { lead, result: { ok: false, warning: errorMessage(error) } };
          }
        });
      }),
    );
    const retriedUrls = new Set(toRetry.map(({ lead }) => normalizeCareersUrl(lead.careersUrl)));
    for (const { lead, result } of retried) {
      if (!result.ok) {
        warnings.push({
          source: lead.company,
          message: result.warning,
          careersUrl: lead.careersUrl,
        });
        continue;
      }
      acceptResult(lead, result);
    }
    // File each shared Phenom site's jobs under its owner (see crawlPhenomSite).
    const leadOrder = new Map(leads.map((lead, index) => [lead, index]));
    for (const site of phenomSites.values()) {
      let owner: CompanyLead | undefined;
      for (const lead of site.leads) {
        if (!owner || (leadOrder.get(lead) ?? -1) > (leadOrder.get(owner) ?? -1)) owner = lead;
      }
      if (!owner) continue;
      const companyId = makeCompanyId(owner.careersUrl);
      for (const id of site.postingIds) {
        const posting = byId.get(id);
        if (posting) byId.set(id, { ...posting, company: owner.company, companyId });
      }
      if (site.partial) {
        warnings.push({ source: owner.company, message: site.partial });
        // Only the first lead saw the cut-short flag; none of the site's leads had a complete read.
        for (const lead of site.leads) completeCompanyIds.delete(makeCompanyId(lead.careersUrl));
      }
    }
    // Anything not retried (skip-listed) keeps its main-pass warning so the failure is still surfaced.
    for (const { lead, result } of failed) {
      if (retriedUrls.has(normalizeCareersUrl(lead.careersUrl))) continue;
      warnings.push({
        source: lead.company,
        message: result.warning,
        careersUrl: lead.careersUrl,
      });
    }
  } finally {
    // Release the shared headless browser (if the run used the browser fallback) once, after all
    // renders are done — main pass AND retry pass — rather than launching and closing one per
    // company or per pass. Bounded by a timeout and never fatal: a hung teardown must not silently
    // burn the run's remaining clock (nor discard the postings we just crawled) — it degrades to a
    // warning, same as any other crawl failure.
    if (renderer.dispose) {
      try {
        await withTimeout(
          Promise.resolve(renderer.dispose()),
          DISPOSE_TIMEOUT_MS,
          "renderer.dispose",
        );
      } catch (error) {
        warnings.push({ source: "directory", message: `Browser cleanup: ${errorMessage(error)}` });
      }
    }
  }

  const skipped = leads.filter((lead) => isUnscrapableHost(lead.careersUrl));
  if (skipped.length > 0) {
    warnings.push({
      source: "directory",
      message: `Skipped ${skipped.length} companies on sites we don't scrape (LinkedIn/Indeed) — review them manually.`,
    });
  }

  // Boards send descriptions as plain text, HTML, or HTML escaped once; store plain text either
  // way, so scoring and the dashboard see the words, not the markup.
  const postings = [...byId.values()].map((posting) => ({
    ...posting,
    description: descriptionText(posting.description),
  }));
  return {
    postings,
    warnings,
    companies: leads,
    skipped,
    completeCompanyIds,
    failedLeadSources: failedSources,
  };
}
