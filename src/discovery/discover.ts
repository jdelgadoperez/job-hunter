import { hostnameOf, normalizeCareersUrl } from "@app/domain/normalize";
import type { ScanProgressEvent } from "@app/domain/scan-progress";
import type { JobPosting, Warning } from "@app/domain/types";
import type { SettingsReader } from "@app/matching/resolve-settings";
import { errorMessage } from "@app/net/error-message";
import type { Fetcher } from "@app/net/fetcher";
import { withTimeout } from "@app/net/with-timeout";
import pLimit from "p-limit";
import { fetchCareersPage } from "./careers-page";
import { makeCompanyId } from "./company-id";
import { BrowserConnector, type PageRenderer } from "./connectors/browser";
import { detectPhenomSite } from "./connectors/phenom";
import { phenomConnector } from "./connectors/registry";
import type { ConnectorContext, ConnectorResult } from "./connectors/types";
import type { DescriptionCache } from "./description-cache";
import { boardAt, boardKey, type PageBoard, resolvePageBoard } from "./embedded-board";
import { type ResolvedAts, resolveAts } from "./resolve-ats";
import type { SharedViewReader } from "./sources/airtable";
import { LEAD_SOURCES } from "./sources/registry";
import type { CompanyLead, LeadSource } from "./sources/types";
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
  /** Optional wall-clock budget (ms) for the whole crawl. Once exceeded, discover stops starting new
   *  leads, connectors that page (Phenom, Workday) stop partway, and the retry pass is skipped,
   *  returning partial results with `truncated: true` and a warning —
   *  so a growing directory degrades to a partial feed instead of blowing a hard job timeout. The
   *  hosted worker sets this below its runner timeout; local scans leave it unset (no budget). */
  budgetMs?: number;
  /** Injectable clock for the budget (default `Date.now`); tests drive it to force truncation. */
  now?: () => number;
  /** Settings reader for key-gated lead sources (threaded to each source). */
  settings: SettingsReader;
  /** Lead sources to run; defaults to the production registry. Injected for tests. */
  sources?: LeadSource[];
  /** Cached job descriptions, so boards without descriptions in their list feed (Workday) only fetch
   *  details for new, changed, or due-for-refresh jobs. Backed by the scan's store. */
  descriptionCache?: DescriptionCache;
  /** Normalized careers URLs to exclude from the retry pass (still attempted on the main pass). */
  skipRetryFor?: Set<string>;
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
  /** True when the crawl stopped early because `budgetMs` was reached: some leads were not crawled
   *  this run, or a connector stopped partway through a board's list. Uncrawled leads remain in
   *  `companies` (the directory diff is unaffected), but the caller should skip the liveness
   *  re-check — "not seen this scan" no longer means "gone". */
  truncated: boolean;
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
  /** Spaces lead starts by `delayMs`; resolves `false` once the budget is spent. */
  waitTurn: () => Promise<boolean>;
};

/** Which crawl lane a lead runs in: its ATS connector's source, else the browser fallback. Hosts we
 *  don't scrape get their own lane, so their instant skips don't queue behind real renders. */
export function laneKey(careersUrl: string): string {
  const source = resolveAts(careersUrl)?.connector.source;
  if (source) return source;
  return isUnscrapableHost(careersUrl) ? "unscrapable" : "browser";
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
): Promise<{ leads: CompanyLead[]; warnings: Warning[] }> {
  const warnings: Warning[] = [];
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
      source.fetch(sourceDeps).catch((error) => ({
        leads: [],
        warnings: [{ source: source.name, message: errorMessage(error) }],
      })),
    ),
  );
  for (const result of results) {
    sourceLeads.push(...result.leads);
    warnings.push(...result.warnings);
  }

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
    if (!byUrl.has(key)) byUrl.set(key, lead);
  }

  return { leads: [...byUrl.values()], warnings };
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

  // Wall-clock budget: a safety valve so the crawl always finishes and persists within the runner's
  // job timeout instead of being hard-killed mid-crawl. Started here so it bounds the whole run.
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const overBudget = (): boolean =>
    deps.budgetMs !== undefined && now() - startedAt >= deps.budgetMs;

  deps.onProgress?.({ kind: "directory" });
  const { leads, warnings } = await collectLeads(deps);
  deps.onProgress?.({ kind: "leads", total: leads.length });

  // What every connector gets: the lead's name, the description cache, and the budget, so a long
  // crawl (Phenom, Workday) stops at it instead of only before the next lead starts.
  const connectorContext = (lead: CompanyLead): ConnectorContext => ({
    companyName: lead.company,
    ...(deps.descriptionCache ? { descriptionCache: deps.descriptionCache } : {}),
    ...(deps.budgetMs !== undefined ? { pastDeadline: overBudget } : {}),
  });

  const browser = new BrowserConnector();
  const byId = new Map<string, JobPosting>();
  let started = 0;

  // Space request *starts* by delayMs without holding a concurrency slot during the
  // wait, so the cap bounds in-flight requests rather than serializing the dead time.
  //
  // Returns `false` when the budget is spent so the caller skips the lead without crawling. The
  // budget check runs INSIDE the serialized gate chain (right before the sleep), not eagerly at
  // call time: all leads' turns are queued up front, so an eager check would still read a
  // not-yet-exhausted clock and chain a `delayMs` sleep for every remaining lead once the budget
  // blows — burning minutes of dead sleep past the budget. Checking within the chain means each
  // turn sees the clock advanced by the fetches that already ran, and over-budget turns resolve
  // immediately with no sleep.
  const makeLane = (cap: number): Lane => {
    let gate = Promise.resolve();
    return {
      limit: pLimit(cap),
      waitTurn: () => {
        const next = gate.then(async () => {
          if (overBudget()) return false;
          if (delayMs > 0) await sleep(delayMs);
          return true;
        });
        gate = next.then(() => undefined);
        return next;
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
      .fetchPostings(base, fetcher, connectorContext(lead))
      .catch((error): ConnectorResult => ({ ok: false, warning: errorMessage(error) }));
    const result = await site.crawl;
    if (!result.ok) return result;
    site.leads.add(lead);
    for (const posting of result.postings) site.postingIds.add(posting.id);
    site.partial = result.partial;
    const { partial: _reportedOnce, ...shared } = result;
    return shared;
  };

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
    // A careers page on the employer's own domain gets one plain GET before the much heavier
    // render: it may be a Phenom site, redirect onto a board we read, or embed exactly one.
    const page = await fetchCareersPage(lead.careersUrl, fetcher);
    if (page) {
      const phenomBase = detectPhenomSite(page.html, page.finalUrl);
      if (phenomBase) return crawlPhenomSite(phenomBase, lead);
      const board = resolvePageBoard(page.finalUrl, page.html);
      if (board) return crawlPageBoard(board, lead);
    }
    const postings = await browser.fetchPostings(lead.careersUrl, lead.company, renderer);
    return { ok: true, postings };
  };

  // A board found through a careers page. It runs under its own platform's concurrency cap, so
  // Workday's cap holds however the board was reached. It skips that lane's start spacing: every
  // lead queued its turn up front, so waiting for one here would hold this browser-lane slot until
  // the whole lane had started.
  const crawlPageBoard = async (board: PageBoard, lead: CompanyLead): Promise<ConnectorResult> => {
    if (board.connector === phenomConnector) return crawlPhenomSite(board.boardToken, lead);
    // A board another lead lists is crawled by that lead; an embed of it only adds the render below.
    const listed = board.signal === "embed" && listedBoards.has(boardKey(board));
    const result: ConnectorResult = listed
      ? { ok: true, postings: [] }
      : await laneByKey(board.connector.source).limit(() => crawlBoard(board, lead));
    // A redirect means the page is the board. An embed is a reading of the page, so when its board
    // fails or is empty the page is still rendered, as before (unless the scan is out of time).
    if (board.signal === "redirect" || (result.ok && result.postings.length > 0)) return result;
    if (overBudget()) return result;
    const postings = await browser.fetchPostings(lead.careersUrl, lead.company, renderer);
    if (result.ok) return { ok: true, postings };
    // The render found what the board couldn't: keep the board's failure visible as a warning.
    if (postings.length > 0) {
      const partial = `embedded ${board.connector.source} board failed: ${result.warning}`;
      return { ok: true, postings, partial };
    }
    return result;
  };

  const failed: { lead: CompanyLead; result: Extract<ConnectorResult, { ok: false }> }[] = [];
  // Leads we never attempted because the wall-clock budget ran out mid-crawl (a `null` result below).
  let skippedOverBudget = 0;
  // Set when a connector stopped partway through a board at the deadline: its unread roles weren't
  // seen this scan, which says nothing about whether they're gone.
  let cutAtDeadline = false;
  try {
    const collected = await Promise.all(
      leads.map(async (lead): Promise<{ lead: CompanyLead; result: ConnectorResult | null }> => {
        // `null` result === skipped because the budget is spent (distinct from a crawl failure).
        // lane.waitTurn() itself skips the politeness sleep once the budget is spent, so remaining leads
        // don't burn `delayMs` each past the deadline.
        const lane = laneFor(lead);
        if (!(await lane.waitTurn())) {
          return { lead, result: null };
        }
        return lane.limit(
          async (): Promise<{ lead: CompanyLead; result: ConnectorResult | null }> => {
            if (overBudget()) {
              return { lead, result: null };
            }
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
          },
        );
      }),
    );

    for (const { lead, result } of collected) {
      if (result === null) {
        skippedOverBudget += 1;
        continue;
      }
      if (!result.ok) {
        failed.push({ lead, result });
        continue;
      }
      if (result.timedOut) cutAtDeadline = true;
      if (result.partial) warnings.push({ source: lead.company, message: result.partial });
      for (const posting of result.postings) {
        byId.set(posting.id, { ...posting, companyId: makeCompanyId(lead.careersUrl) });
      }
    }

    // Retry the failed leads once — unless the budget is spent (skip the expensive, slow second pass)
    // or a lead is explicitly skip-listed. Unlike the main pass, the retry pass emits progress too, so
    // a long retry over hundreds of failures is visible in the logs rather than a silent stall.
    const skipRetryFor = deps.skipRetryFor ?? new Set<string>();
    const toRetry = overBudget()
      ? []
      : failed.filter(({ lead }) => !skipRetryFor.has(normalizeCareersUrl(lead.careersUrl)));
    // Failed Phenom crawls are dropped so the retry pass crawls those sites again.
    for (const site of phenomSites.values()) {
      if (site.leads.size === 0) delete site.crawl;
    }
    let retryStarted = 0;
    // Leads we entered the retry pass for but abandoned because the budget ran out mid-pass. They
    // fall through to the main-pass-warning loop below so they keep their original failure reason.
    const retryAbandoned = new Set<string>();
    const retried = await Promise.all(
      toRetry.map(
        async ({ lead }): Promise<{ lead: CompanyLead; result: ConnectorResult | null }> => {
          // Same budget-aware wait as the main pass: if the budget is spent partway through the retry
          // pass, lane.waitTurn() returns false without sleeping. `null` === abandoned; the lead keeps its
          // main-pass warning (surfaced by the loop below).
          const lane = laneFor(lead);
          if (!(await lane.waitTurn())) {
            retryAbandoned.add(normalizeCareersUrl(lead.careersUrl));
            return { lead, result: null };
          }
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
        },
      ),
    );
    const retriedUrls = new Set(toRetry.map(({ lead }) => normalizeCareersUrl(lead.careersUrl)));
    for (const { lead, result } of retried) {
      if (result === null) continue; // budget-abandoned — handled by the main-pass-warning loop below
      if (!result.ok) {
        warnings.push({
          source: lead.company,
          message: result.warning,
          careersUrl: lead.careersUrl,
        });
        continue;
      }
      if (result.timedOut) cutAtDeadline = true;
      if (result.partial) warnings.push({ source: lead.company, message: result.partial });
      for (const posting of result.postings) {
        byId.set(posting.id, { ...posting, companyId: makeCompanyId(lead.careersUrl) });
      }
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
      if (site.partial) warnings.push({ source: owner.company, message: site.partial });
    }
    // Anything not retried (skip-listed, or skipped/abandoned because the budget ran out) keeps its
    // main-pass warning so the failure is still surfaced.
    for (const { lead, result } of failed) {
      const key = normalizeCareersUrl(lead.careersUrl);
      if (retriedUrls.has(key) && !retryAbandoned.has(key)) continue;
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

  const truncated = skippedOverBudget > 0 || cutAtDeadline;
  if (skippedOverBudget > 0) {
    warnings.push({
      source: "directory",
      message: `Time budget reached — crawled ${started}/${leads.length} companies this run; the remaining ${skippedOverBudget} will be picked up next run.`,
    });
  }

  return { postings: [...byId.values()], warnings, companies: leads, skipped, truncated };
}
