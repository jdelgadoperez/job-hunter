import { makeCompanyId } from "@app/discovery/company-id";
import { standInDescription } from "@app/discovery/connectors/job-description";
import { boardSources, connectorBySource } from "@app/discovery/connectors/registry";
import { SITEMAP_SOURCE } from "@app/discovery/connectors/sitemap-jobs";
import { workdayPostingAvailable } from "@app/discovery/connectors/workday";
import { type DiscoverDeps, discover } from "@app/discovery/discover";
import {
  addBoardFeed,
  listBoardFeeds,
  removeBoardFeed,
} from "@app/discovery/feed/board-feed-settings";
import { isBoardFeedSource, JOB_BOARD_FEED_SOURCE } from "@app/discovery/feed/job-board-feed";
import { isPackBoardSource } from "@app/discovery/feed/pack-boards";
import { isOtherPackFeedPosting } from "@app/discovery/feed/pack-feeds";
import type { PostingFeed } from "@app/discovery/feed/posting-feed";
import { PoliteSites } from "@app/discovery/polite-site";
import type { ScanScope, ScanStore } from "@app/discovery/scan-store";
import {
  BASELINE_SCANS,
  baselineCounts,
  countBySource,
  yieldDrops,
} from "@app/discovery/source-yield";
import { LEAD_SOURCES, personalOnly } from "@app/discovery/sources/registry";
import type { CompanyLead } from "@app/discovery/sources/types";
import {
  addUserSearchBoard,
  findUserSearchBoard,
  removeUserSearchBoard,
  type UserSearchBoardInput,
  updateUserSearchBoard,
} from "@app/discovery/user-search-boards";
import { FIELD_PACKS, isPackActive, parsePackModes } from "@app/domain/field-packs";
import { normalizeCareersUrl } from "@app/domain/normalize";
import { descriptionText } from "@app/domain/plain-text";
import type { ScanProgressEvent } from "@app/domain/scan-progress";
import type { JobPosting, Scorer, SkillProfile, Warning } from "@app/domain/types";
import { detectLiveness, type LivenessSignal } from "@app/freshness/detect-liveness";
import { fetchLivenessSignal, fetchLivenessSignalsForBoard } from "@app/freshness/fetch-liveness";
import { fieldPackAreas } from "@app/matching/field-pack-settings";
import { parseCountry } from "@app/matching/location-filter";
import { resolveHomeCountry } from "@app/matching/resolve-settings";
import type { ScoreOutcome } from "@app/matching/score-run";
import { searchLinksView } from "@app/matching/search-links-settings";
import { FIELD_PACKS_SETTING, HOME_COUNTRY_SETTING } from "@app/matching/settings-keys";
import { errorMessage } from "@app/net/error-message";
import type { Fetcher } from "@app/net/fetcher";
import { detectHomeCountry } from "@app/profile/detect-home-country";
import type { ResumeAiClient } from "@app/profile/resume-ai";
import { profileFromResume } from "@app/profile/resume-profile";
import type { CompanyRef, Repository } from "@app/storage/repository";
import pLimit from "p-limit";
import { toMatchJson } from "./json-output";
import { scoreBadge, style } from "./style";

export type Logger = (message: string) => void;

export function trackAdd(
  repo: Repository,
  url: string,
  name: string | undefined,
  log: Logger,
): void {
  repo.addTrackedCompany(url, name);
  log(style.success(`Tracking ${name ? `${name} (${url})` : url}`));
}

export function trackList(repo: Repository, log: Logger): void {
  const companies = repo.listTrackedCompanies();
  if (companies.length === 0) {
    log(style.dim("No tracked companies. Add one with `job-hunter track add <careers-url>`."));
    return;
  }
  for (const company of companies) {
    const url = style.url(company.careersUrl);
    log(company.name ? `- ${style.bold(company.name)} — ${url}` : `- ${url}`);
  }
}

export function trackRemove(repo: Repository, url: string, log: Logger): void {
  log(
    repo.removeTrackedCompany(url)
      ? style.success(`Removed ${url}`)
      : style.warn(`Not tracked: ${url}`),
  );
}

/** `job-hunter feeds add <url> [--name]`: add a job-board RSS/Atom feed to local scans. */
export function feedsAdd(
  repo: Repository,
  url: string,
  name: string | undefined,
  log: Logger,
): boolean {
  try {
    addBoardFeed(repo, { url, ...(name ? { name } : {}) });
  } catch (error) {
    log(style.warn(errorMessage(error)));
    return false;
  }
  log(style.success(`Added feed ${name ? `${name} (${url})` : url}`));
  return true;
}

export function feedsList(repo: Repository, log: Logger): void {
  const feeds = listBoardFeeds(repo);
  if (feeds.length === 0) {
    log(style.dim("No job-board feeds. Add one with `job-hunter feeds add <feed-url>`."));
    return;
  }
  for (const feed of feeds) {
    const url = style.url(feed.url);
    log(feed.name ? `- ${style.bold(feed.name)} — ${url}` : `- ${url}`);
  }
}

/** `job-hunter boards add`: add a search board of the user's own. Nothing is requested. */
export function boardsAdd(repo: Repository, input: UserSearchBoardInput, log: Logger): boolean {
  try {
    const board = addUserSearchBoard(repo, input);
    log(style.success(`Added ${board.name}. \`job-hunter boards\` shows its search link.`));
    return true;
  } catch (error) {
    log(style.warn(errorMessage(error)));
    return false;
  }
}

/** `job-hunter boards edit`: change only the given fields; an empty one clears that filter. */
export function boardsEdit(
  repo: Repository,
  idOrName: string,
  patch: Partial<UserSearchBoardInput>,
  log: Logger,
): boolean {
  const board = findUserSearchBoard(repo, idOrName);
  if (!board) {
    log(style.warn(`Not one of your boards: ${idOrName}`));
    return false;
  }
  try {
    const { id, ...current } = board;
    updateUserSearchBoard(repo, id, { ...current, ...patch });
    log(style.success(`Updated ${patch.name?.trim() || board.name}`));
    return true;
  } catch (error) {
    log(style.warn(errorMessage(error)));
    return false;
  }
}

export function boardsRemove(repo: Repository, idOrName: string, log: Logger): boolean {
  const board = findUserSearchBoard(repo, idOrName);
  if (!board) {
    log(style.warn(`Not one of your boards: ${idOrName}`));
    return false;
  }
  removeUserSearchBoard(repo, board.id);
  log(style.success(`Removed ${board.name}`));
  return true;
}

/** Print search links for the boards job-hunter can't read, filled from the user's profile. */
export function boardsList(
  repo: Repository,
  opts: { keyword?: string; remote?: boolean },
  log: Logger,
): void {
  const view = searchLinksView(repo, repo.getLatestProfile(), opts);
  const filters = [view.keyword ? `"${view.keyword}"` : "no keyword", view.remote ? "remote" : null]
    .filter(Boolean)
    .join(", ");
  log(style.dim(`Boards to check (${filters}). Open these in your browser:`));
  for (const link of view.links) {
    const applied = link.applied.length > 0 ? link.applied.join(", ") : "no filters";
    const notes = link.custom ? `${applied}; yours` : applied;
    log(`- ${style.bold(link.name)} ${style.dim(`(${notes})`)} — ${style.url(link.url)}`);
  }
}

export function feedsRemove(repo: Repository, url: string, log: Logger): void {
  log(removeBoardFeed(repo, url) ? style.success(`Removed ${url}`) : style.warn(`No feed: ${url}`));
}

export type ProfileDeps = {
  repo: Repository;
  /** Injected so tests don't read a real file; defaults to the resume reader in production. */
  readResume: (filePath: string) => Promise<string>;
  /** Claude resume parsing, when the Settings toggle is on and a key is set. */
  aiClient?: ResumeAiClient;
};

export async function runProfile(
  deps: ProfileDeps,
  resumePath: string,
  log: Logger,
): Promise<SkillProfile> {
  const resumeText = await deps.readResume(resumePath);
  const profile = await profileFromResume(deps.repo, resumeText, {
    ...(deps.aiClient ? { aiClient: deps.aiClient } : {}),
    onWarning: (message) => log(style.warn(message)),
  });
  deps.repo.saveProfile(profile);
  const detected = detectHomeCountry(resumeText, resolveHomeCountry(deps.repo));
  if (detected !== undefined) deps.repo.setSetting(HOME_COUNTRY_SETTING, detected);
  log(
    style.success(
      `Saved profile: ${profile.skills.length} skill(s) extracted from ${resumePath}` +
        (profile.parsedWith === "ai" ? " (keywords + Claude)." : "."),
    ),
  );
  if (profile.skills.length === 0) {
    log(
      style.warn(
        deps.repo.getSkillDictionary().length === 0
          ? "No skills found: the skill dictionary is empty, so only a short built-in list of engineering skills was checked. Restarting job-hunter re-seeds an empty dictionary."
          : "No skills found in this resume. Check that the file has readable text (a scanned PDF has none) and lists your skills, or add missing skills in the dashboard's Skills tab.",
      ),
    );
  }
  const unknown = profile.unknownSkills ?? [];
  if (unknown.length > 0) {
    log(
      style.dim(
        `Not in the skill dictionary: ${unknown.map((u) => u.name).join(", ")}. Add them in the dashboard's Skills tab to match on them.`,
      ),
    );
  }
  return profile;
}

export type ScanDeps = {
  repo: Repository;
  profile: SkillProfile;
  scorer: Scorer;
  discoverDeps: DiscoverDeps;
  /** Optional remote feed; when set, the scan sources in hybrid remote mode (see `runSourcing`). */
  feed?: PostingFeed;
  /** Job-board feeds the user added (RSS/Atom). Forwarded to `runSourcing`. */
  boardFeeds?: PostingFeed[];
  /** Optional structured progress (directory read, per-company, scoring, summary). */
  onProgress?: (event: ScanProgressEvent) => void;
  /** `"retry"` runs a scoped rescan (only the given tracked companies): no directory bookkeeping,
   * and the in-run retry pass is NOT skip-listed (those companies are exactly what we want to
   * retry). Defaults to `"full"`. */
  scope?: ScanScope;
  /** The freshness window (hours) for building the incremental skip-set; ignored unless scope is
   * `"incremental"`. Forwarded to `runSourcing`. */
  freshnessHours?: number;
};

export type ScanOutcome = {
  count: number;
  warnings: Warning[];
  /** Directory companies that appeared / disappeared vs. the previous scan. */
  newCompanies: CompanyRef[];
  removedCompanies: CompanyRef[];
  /** Postings marked expired this run: no longer listed on a board read in full, or confirmed closed
   *  by a liveness re-check. */
  expired: number;
};

/** Dependencies for the sourcing-only pipeline — no scorer, no profile (the worker has neither). */
export type SourcingDeps = {
  repo: ScanStore;
  discoverDeps: DiscoverDeps;
  /**
   * Optional remote feed. When set, the scan runs in **hybrid remote mode**: pull the shared feed
   * AND locally crawl only the user's tracked companies plus any personal lead sources (the cloud
   * worker already covers the shared directory, and never runs personal sources). When absent, run
   * the full local crawl.
   */
  feed?: PostingFeed;
  /**
   * Posting feeds merged into the scan: the user's own job-board feeds (RSS/Atom, see
   * `job-board-feed.ts`, personal: never passed by the hosted worker) and the field packs'
   * multi-company feeds (`pack-feeds.ts`; the hosted worker passes every pack's). Read on full and
   * incremental scans in either mode, not on a scoped retry.
   */
  boardFeeds?: PostingFeed[];
  onProgress?: (event: ScanProgressEvent) => void;
  /** `"retry"` scopes the run to the crawled subset: no removed-diff and no liveness re-check; only
   * postings of the companies it read in full can expire.
   * Defaults to `"full"` (the normal whole-directory scan and the hosted worker). */
  scope?: ScanScope;
  /** The freshness window (hours) for building the incremental skip-set; ignored unless scope is
   * `"incremental"`. */
  freshnessHours?: number;
  /**
   * On a `"retry"` scan, restricts the shared feed to postings whose `companyId` is in this set (the
   * needs-attention companies). A posting with no `companyId` is never matched — `undefined` means
   * "unknown", not "wildcard". Absent (the full-scan default) applies no filtering.
   */
  companyIdFilter?: Set<string>;
  /**
   * The needs-attention companies the filter above was built from, so the feed side can report which
   * of them actually recovered this run (see `SourcingOutcome.recoveredFromFeed`).
   */
  needsAttention?: CompanyRef[];
  /**
   * The user's field-pack areas (`fieldPackAreas`). A hybrid scan keeps shared-feed postings from
   * pack job feeds only for these packs. Absent: every pack active in the user's settings.
   */
  packAreas?: ReadonlySet<string>;
};

/** Result of a sourcing run: the postings + companies seen, the directory diff, and expiry count. */
export type SourcingOutcome = {
  scanId: number;
  postings: JobPosting[];
  companies: CompanyLead[];
  warnings: Warning[];
  newCompanies: CompanyRef[];
  removedCompanies: CompanyRef[];
  expired: number;
  /** Needs-attention companies whose postings reappeared in the shared feed this run — cleared from
   * `failed_leads` by `runScan` even though they weren't locally crawled. */
  recoveredFromFeed?: CompanyRef[];
  /** Lead sources (or the shared feed) that couldn't be read this run. Their companies weren't
   *  crawled, so nothing of theirs was expired; the hosted worker reports this as a failed run. */
  failedLeadSources: string[];
  /** Sources that found far fewer postings than in recent full scans (see `yieldDrops` and
   *  `baselineCounts`); each also has a warning. The hosted worker reports these as a failed run. */
  yieldDrops: string[];
};

/**
 * How long a source that failed to load (a job-board feed, the shared feed, the directory) holds off
 * the liveness re-check for its postings, counted from when each was last actually fetched. Past it
 * they get re-checked like any unseen posting, so a source that stays broken doesn't keep its roles
 * listed forever. Nothing expires unless a re-check confirms it's closed either way.
 */
export const FEED_OUTAGE_GRACE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The shared **sourcing** half of a scan: open a scan, snapshot+diff the directory, upsert postings
 * (stamping the scan), re-check liveness, expire vanished postings, and record the outcome — with
 * **no scoring**. Depends only on a `ScanStore`, so the same pipeline drives the local SQLite scan
 * and the hosted Postgres scanner worker. Never logs; the caller decides how to surface the result.
 */
export async function runSourcing(deps: SourcingDeps): Promise<SourcingOutcome> {
  const { repo } = deps;
  const scope = deps.scope ?? "full";
  // `await` every store call: a no-op for the synchronous SQLite Repository, but required for an
  // async Postgres-backed store (both satisfy the ScanStore seam).
  const scanId = await repo.startScan(scope);
  try {
    return await sourceScan(deps, scanId, scope);
  } catch (error) {
    // Say why the scan didn't finish, then let the caller handle the error as before. Recording it
    // must not hide the original error.
    try {
      await repo.failScan(scanId, errorMessage(error));
    } catch {
      // The store itself may be what failed.
    }
    throw error;
  }
}

/** Everything `runSourcing` does after opening the scan. */
async function sourceScan(
  deps: SourcingDeps,
  scanId: number,
  scope: ScanScope,
): Promise<SourcingOutcome> {
  const { repo, feed, onProgress } = deps;

  // For an incremental scan, skip directory companies crawled within the freshness window. Built
  // here so the same skip-set flows to whichever sourcing path runs (feed+tracked or full crawl).
  const skipCareersUrls =
    scope === "incremental"
      ? new Set(
          (await repo.listFreshCompanyUrls(deps.freshnessHours ?? 0)).map((url) =>
            normalizeCareersUrl(url),
          ),
        )
      : undefined;
  // One set of careers sites for the whole scan, so the liveness re-checks below keep the crawl's
  // robots.txt answers, spacing and blocks.
  const politeSites =
    deps.discoverDeps.politeSites ??
    new PoliteSites(deps.discoverDeps.fetcher, deps.discoverDeps.pacing);
  const discoverDeps = {
    ...deps.discoverDeps,
    politeSites,
    ...(skipCareersUrls ? { skipCareersUrls } : {}),
  };

  // Remote mode (feed set): pull the shared feed AND crawl only tracked companies locally. Otherwise
  // run the full local crawl. Both yield postings + the companies to snapshot + any warnings.
  const sourced = feed
    ? await sourceFromFeedAndTracked(
        feed,
        discoverDeps,
        onProgress,
        deps.companyIdFilter,
        deps.needsAttention,
        deps.packAreas,
      )
    : await sourceFromFullCrawl(discoverDeps, onProgress);
  const { companies, recoveredFromFeed, completeCompanyIds, mainSourceFailed } = sourced;
  const { postings, warnings, failedFeedSources } =
    scope === "retry" || !deps.boardFeeds?.length
      ? { ...sourced, failedFeedSources: new Set<string>() }
      : await withBoardFeeds(sourced, deps.boardFeeds);

  // A scoped retry only crawls a subset, so the whole-directory removed-diff would flag every
  // uncrawled healthy company as "gone". Skip it; still upsert the crawled companies.
  const diff = await repo.recordDirectory(
    scanId,
    companies.map((c) => ({ careersUrl: c.careersUrl, name: c.company })),
    // A directory that couldn't be read would list every company as removed, so skip it then too.
    { computeRemoved: scope === "full" && !mainSourceFailed },
  );

  // Done before scoring as well as saving, so a posting is scored on the text it keeps.
  const described = await keepStoredDescriptions(repo, postings);

  // Enrich each posting with a normalized country derived from its location string — but only when
  // it doesn't already carry one. A feed-sourced posting may arrive with an authoritative country
  // from upstream; re-parsing its (looser) location string could overwrite that with a worse value,
  // so we never clobber an existing country. parseCountry is conservative: undefined when unparseable.
  const enriched = described.map((p) => {
    if (p.country !== undefined) return p;
    const country = parseCountry(p.location);
    return country !== undefined ? { ...p, country } : p;
  });

  // The write phase is silent and, for a network-backed store, the slowest part of a crawl — emit a
  // progress event so a stall here is visible rather than looking frozen after the last company.
  onProgress?.({ kind: "persisting", total: enriched.length });
  // Prefer one bulk round-trip when the store offers it (the Postgres worker); fall back to the
  // serial upsert for the synchronous SQLite Repository, which has no per-row round-trip cost.
  if (repo.savePostings) await repo.savePostings(enriched, scanId);
  else for (const posting of enriched) await repo.savePosting(posting, scanId);

  // Only postings confirmed closed expire: gone from a board this scan read in full, or confirmed by
  // a liveness re-check. A company dropping out of the directory, or a source that's down, never
  // expires anything by itself.
  const { expired, warnings: recheckWarnings } = await expireClosedPostings(repo, scanId, {
    scope,
    companies,
    completeCompanyIds,
    freshCareersUrls: skipCareersUrls,
    failedFeedSources,
    mainSourceFailed,
    fetcher: deps.discoverDeps.fetcher,
    politeSites,
    onProgress,
  });
  // A source that found far fewer postings than in recent full scans probably broke quietly. Only
  // full scans are compared: an incremental scan skips a different set of recently crawled
  // companies each time, and a retry crawls a handful, so their counts swing for no reason. A scan
  // whose directory or shared feed failed neither compares nor records its counts: it already
  // reports that failure, and its shrunken counts would hide the next real drop.
  const sourceCounts = countBySource(postings);
  const healthy = scope === "full" && !mainSourceFailed;
  const yieldWarnings = healthy
    ? yieldDrops(
        sourceCounts,
        baselineCounts(await repo.recentSourceCounts("full", BASELINE_SCANS)),
      )
    : [];
  await repo.finishScan(scanId, {
    postingsSeen: postings.length,
    companiesSeen: companies.length,
    ...(healthy ? { sourceCounts } : {}),
    ...diff,
  });

  return {
    scanId,
    postings: described,
    companies,
    warnings: [...warnings, ...recheckWarnings, ...yieldWarnings],
    yieldDrops: yieldWarnings.map((w) => w.source),
    expired,
    recoveredFromFeed,
    failedLeadSources: sourced.failedLeadSources,
    ...diff,
  };
}

/**
 * Give each posting whose description couldn't be read this scan the one already stored for it, so
 * a failed read doesn't replace good text. A posting with no real text stored (it's new, or an
 * earlier scan could only store its stand-in) keeps the description it came with.
 */
async function keepStoredDescriptions(
  repo: ScanStore,
  postings: JobPosting[],
): Promise<JobPosting[]> {
  const unread = postings.filter((p) => p.descriptionUnread).map((p) => p.id);
  if (unread.length === 0) return postings;
  const stored = await repo.getPostingDescriptions(unread);
  return postings.map((posting) => {
    if (!posting.descriptionUnread) return posting;
    const { descriptionUnread: _resolved, ...rest } = posting;
    const text = stored.get(posting.id);
    // Stored descriptions went through `descriptionText`, so compare the stand-in the same way.
    const isStandIn = text === descriptionText(standInDescription(posting));
    return !text || isStandIn ? rest : { ...rest, description: text };
  });
}

/**
 * Add the postings from the user's job-board feeds. A posting already found another way (same id)
 * keeps the crawled copy, which usually carries the fuller description. One feed failing only adds
 * a warning.
 */
async function withBoardFeeds(
  sourced: { postings: JobPosting[]; warnings: Warning[] },
  boardFeeds: PostingFeed[],
): Promise<{ postings: JobPosting[]; warnings: Warning[]; failedFeedSources: Set<string> }> {
  // A feed shouldn't throw (it degrades to a warning), but one bad feed must never abort a scan.
  const results = await Promise.all(
    boardFeeds.map((boardFeed) =>
      boardFeed.fetch().catch((error: unknown) => ({
        postings: [] as JobPosting[],
        warnings: [
          {
            // A board feed warns under the bare prefix, as `JobBoardFeed` itself does.
            source:
              boardFeed.source && !isBoardFeedSource(boardFeed.source)
                ? boardFeed.source
                : JOB_BOARD_FEED_SOURCE,
            message: errorMessage(error),
          },
        ],
      })),
    ),
  );
  const byId = new Map(sourced.postings.map((p) => [p.id, p]));
  const warnings = [...sourced.warnings];
  const failedFeedSources = new Set<string>();
  results.forEach((result, i) => {
    for (const posting of result.postings) if (!byId.has(posting.id)) byId.set(posting.id, posting);
    warnings.push(...result.warnings);
    // A feed that warned failed to load, at least in part (a paged feed can fail after page 1),
    // so it may have missed some of its roles. An empty feed has no warning.
    if (result.warnings.length > 0) {
      const source = boardFeeds[i]?.source ?? JOB_BOARD_FEED_SOURCE;
      failedFeedSources.add(source);
      // Board-feed postings saved before sources were per feed carry the bare prefix until their
      // feed is next read. Hold those too: they can't be told apart, and the grace window bounds it.
      if (isBoardFeedSource(source)) failedFeedSources.add(JOB_BOARD_FEED_SOURCE);
    }
  });
  return { postings: [...byId.values()], warnings, failedFeedSources };
}

type SourceResult = {
  postings: JobPosting[];
  companies: CompanyLead[];
  warnings: Warning[];
  recoveredFromFeed?: CompanyRef[];
  /** Companies whose whole job list was read this run (see `DiscoverResult.completeCompanyIds`). */
  completeCompanyIds: Set<string>;
  /** Lead sources, or the shared feed, that couldn't be read this run. */
  failedLeadSources: string[];
  /** The scan's main source of companies failed: the directory in a full local crawl, the shared
   *  feed in hybrid mode. Postings it would have covered are held, not re-checked. */
  mainSourceFailed: boolean;
};

/** Full local crawl: the directory sources + tracked companies (today's default behavior). */
async function sourceFromFullCrawl(
  discoverDeps: DiscoverDeps,
  onProgress?: (event: ScanProgressEvent) => void,
): Promise<SourceResult> {
  const {
    postings,
    warnings,
    companies = [],
    completeCompanyIds = new Set<string>(),
    failedLeadSources = [],
  } = await discover({
    ...discoverDeps,
    onProgress,
  });
  return {
    postings,
    companies,
    warnings,
    completeCompanyIds,
    failedLeadSources,
    mainSourceFailed: failedLeadSources.length > 0,
  };
}

/**
 * Hybrid remote mode: the shared feed plus a local crawl of ONLY the user's tracked companies and
 * personal lead sources (e.g. The Muse). Filtering `sources` down to the personal ones makes
 * `collectLeads` skip the shared directory the cloud worker already crawls, while still running the
 * sources the worker never publishes. A retry scan passes `sources: []`, so it stays scoped to the
 * needs-attention companies. Feed + local postings merge by id (a posting in
 * both — e.g. a tracked company also in the feed — collapses to one).
 *
 * `companyIdFilter`, when present (a `"retry"` scan), restricts the feed to postings belonging to
 * needs-attention companies: a posting passes only when it carries a `companyId` AND that id is in
 * the filter. A posting with no `companyId` is dropped under a filter — NULL means "unknown", never
 * "wildcard" — but a full scan (no filter) keeps feed postings, companyId or not. Either way,
 * postings from the job feeds of field packs the user hasn't turned on are dropped first.
 * `needsAttention` (the same companies the filter was built from) lets us report which of them
 * actually reappeared in the (filtered) feed this run, so `runScan` can clear them from
 * `failed_leads` even though they weren't locally crawled.
 */
async function sourceFromFeedAndTracked(
  feed: PostingFeed,
  discoverDeps: DiscoverDeps,
  onProgress?: (event: ScanProgressEvent) => void,
  companyIdFilter?: Set<string>,
  needsAttention?: CompanyRef[],
  packAreas?: ReadonlySet<string>,
): Promise<SourceResult> {
  const feedResult = await feed.fetch();
  // The shared feed carries every field pack's job feeds (Jobicy, USAJobs); keep only the user's
  // packs, as a local scan would. Pack *employers* aren't filtered: their other roles (an engineer
  // at a pet insurer) still matter to users outside the pack, and scoring already ranks roles from
  // a field the user doesn't work in low.
  const packs = packAreas ?? activePacks(discoverDeps.settings);
  const feedPostings = feedResult.postings.filter((p) => {
    if (isOtherPackFeedPosting(p, packs)) return false;
    return companyIdFilter ? p.companyId !== undefined && companyIdFilter.has(p.companyId) : true;
  });
  const sources = personalOnly(discoverDeps.sources ?? LEAD_SOURCES);
  const local = await discover({ ...discoverDeps, sources, onProgress });
  const byId = new Map<string, JobPosting>();
  for (const posting of feedPostings) byId.set(posting.id, posting);
  for (const posting of local.postings) {
    // A description the local crawl couldn't read stays marked unread, so the stored one still
    // wins, but the feed's copy stands in better than the title and location.
    const feedCopy = posting.descriptionUnread ? byId.get(posting.id) : undefined;
    byId.set(posting.id, feedCopy ? { ...posting, description: feedCopy.description } : posting);
  }

  const feedCompanyIds = new Set(
    feedPostings.map((p) => p.companyId).filter((id) => id !== undefined),
  );
  const recoveredFromFeed = needsAttention?.filter((c) =>
    feedCompanyIds.has(makeCompanyId(c.careersUrl)),
  );

  // The feed reports a failed read as warnings (a page that fails fails the whole read).
  const feedFailed = feedResult.warnings.length > 0;
  return {
    postings: [...byId.values()],
    companies: local.companies ?? [],
    warnings: [...feedResult.warnings, ...local.warnings],
    ...(recoveredFromFeed ? { recoveredFromFeed } : {}),
    completeCompanyIds: local.completeCompanyIds ?? new Set<string>(),
    failedLeadSources: [...(feedFailed ? ["feed"] : []), ...(local.failedLeadSources ?? [])],
    mainSourceFailed: feedFailed,
  };
}

/** Packs active in the user's settings (core packs unless excluded, opt-in packs once included). */
function activePacks(settings: DiscoverDeps["settings"]): Set<string> {
  const modes = parsePackModes(settings.getSetting(FIELD_PACKS_SETTING));
  return new Set(FIELD_PACKS.filter((pack) => isPackActive(pack.id, modes)).map((pack) => pack.id));
}

/**
 * Run a full local scan: source postings (`runSourcing`), then score every one with the injected
 * scorer (the free heuristic in `scan`), and report the outcome. Scoring is the only thing this adds
 * over `runSourcing`; everything sourcing-related lives there so the hosted worker can reuse it.
 */
export async function runScan(deps: ScanDeps, log: Logger): Promise<ScanOutcome> {
  const { onProgress, repo } = deps;
  const scope = deps.scope ?? "full";

  // Full scans skip re-hammering known-bad companies in discovery's in-run retry pass. A scoped
  // `--retry-failed` run is the opposite: those companies are exactly what we want to retry, so
  // the skip-list is empty there.
  const skipRetryFor = scope === "full" ? new Set(repo.listRetrySkipUrls()) : new Set<string>();

  // A retry scan scopes the shared feed to exactly the needs-attention companies, so it never
  // re-surfaces unrelated feed postings under a scoped rescan. Derived here (not by the caller) so
  // both scoped entry points (the CLI's `--retry-failed` and the scheduled retry runner) get this
  // for free without passing anything extra.
  const needsAttention = scope === "retry" ? repo.listNeedsAttention() : [];
  const companyIdFilter =
    scope === "retry" ? new Set(needsAttention.map((c) => makeCompanyId(c.careersUrl))) : undefined;

  const sourced = await runSourcing({
    repo,
    discoverDeps: { ...deps.discoverDeps, skipRetryFor },
    ...(deps.feed ? { feed: deps.feed } : {}),
    ...(deps.boardFeeds ? { boardFeeds: deps.boardFeeds } : {}),
    scope,
    ...(deps.freshnessHours !== undefined ? { freshnessHours: deps.freshnessHours } : {}),
    onProgress,
    ...(companyIdFilter ? { companyIdFilter, needsAttention } : {}),
    packAreas: fieldPackAreas(repo),
  });

  onProgress?.({ kind: "scoring", total: sourced.postings.length });
  // Score concurrently (bounded): each `score` is a network-bound LLM call, so a small cap turns a
  // serial wait into parallel throughput without hammering the provider. SQLite writes are
  // synchronous, so the `saveMatchResult` calls can't interleave mid-statement.
  const scoreLimit = pLimit(SCORE_CONCURRENCY);
  // Warnings raised after sourcing (scoring, failure history). They join the returned `warnings`
  // so callers surface them like discovery warnings instead of only seeing them in `log`.
  const scanWarnings: Warning[] = [];
  const scoreFailures: string[] = [];
  await Promise.all(
    sourced.postings.map((posting) =>
      scoreLimit(async () => {
        try {
          // Heuristic save: never overwrites an AI score or a remembered triage drop.
          repo.saveHeuristicResult(posting.id, await deps.scorer.score(deps.profile, posting));
        } catch (error) {
          // Failures degrade, never crash: sourcing already committed; a single posting's scoring
          // failure must not abort the scan (mirrors recordScanFailures below).
          const message = errorMessage(error);
          scoreFailures.push(message);
          log(style.warn(`  ! Failed to score posting ${posting.id}: ${message}`));
        }
      }),
    ),
  );

  // One summary warning rather than one per posting: a systematic failure (e.g. a bad dictionary)
  // would otherwise bury every other warning. Per-posting detail stays in `log` (the run log).
  if (scoreFailures.length) {
    scanWarnings.push({
      source: "scoring",
      message: `Failed to score ${scoreFailures.length} of ${sourced.postings.length} posting(s): ${scoreFailures[0]}`,
    });
  }

  const perCompanyFailures = sourced.warnings
    .filter((w): w is Warning & { careersUrl: string } => w.careersUrl !== undefined)
    // `Warning.source` carries the company label for careersUrl-bearing per-company warnings,
    // set by `discover()` from `lead.company`.
    .map((w) => ({ careersUrl: w.careersUrl, company: w.source, message: w.message }));
  // "Attempted" includes companies actually crawled AND needs-attention companies that recovered
  // via the (filtered) shared feed without being locally crawled — both are "we now know this
  // company's status this run" and should be eligible for a failed_leads clear.
  const attemptedUrls = [
    ...sourced.companies.map((c) => c.careersUrl),
    ...(sourced.recoveredFromFeed ?? []).map((c) => c.careersUrl),
  ];
  try {
    repo.recordScanFailures(sourced.scanId, perCompanyFailures, attemptedUrls);
  } catch (error) {
    // Failures degrade, never crash: the scan itself already succeeded by this point.
    scanWarnings.push({
      source: "scan-history",
      message: `Failed to record scan-failure history: ${errorMessage(error)}`,
    });
  }
  const warnings = [...sourced.warnings, ...scanWarnings];

  onProgress?.({ kind: "summary", count: sourced.postings.length });
  log(style.success(`Scanned and scored ${sourced.postings.length} posting(s).`));
  if (sourced.newCompanies.length || sourced.removedCompanies.length || sourced.expired) {
    log(
      `  Directory: ${style.success(`+${sourced.newCompanies.length} new`)}, ${style.warn(`-${sourced.removedCompanies.length} gone`)}; expired ${sourced.expired} posting(s).`,
    );
  }
  for (const warning of warnings) {
    log(style.warn(`  ! [${warning.source}] ${warning.message}`));
  }
  return {
    count: sourced.postings.length,
    warnings,
    newCompanies: sourced.newCompanies,
    removedCompanies: sourced.removedCompanies,
    expired: sourced.expired,
  };
}

const SCORE_CONCURRENCY = 4;
const RECHECK_CONCURRENCY = 4;
/** Re-check cap for board types the crawl also runs in a tight lane: Workday rate-limits by client
 *  IP, and postings with no connector are re-checked one URL at a time. */
const RECHECK_TIGHT_CONCURRENCY = 2;
/** Spacing between two re-check requests to one pack board, and how many it gets per scan. */
const PACK_BOARD_RECHECK_SPACING_MS = 1_000;
const PACK_BOARD_RECHECKS_PER_SCAN = 50;
/** Workday job pages read before finding no posted flag on any of them is worth a warning. */
const WORKDAY_FLAG_MIN_PAGES = 20;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Whether a posting came from crawling a company's own board (an ATS connector or its rendered
 *  careers page), as opposed to a multi-company feed. Only these can be judged by a company read. */
function isBoardSource(source: string): boolean {
  return source === "browser" || boardSources.has(source);
}

type ExpiryContext = {
  scope: ScanScope;
  /** Companies crawled this run, whatever the outcome. */
  companies: CompanyLead[];
  completeCompanyIds: Set<string>;
  /** An incremental scan's recently crawled companies (normalized careers URLs), not crawled now. */
  freshCareersUrls: Set<string> | undefined;
  failedFeedSources: Set<string>;
  mainSourceFailed: boolean;
  fetcher: Fetcher;
  politeSites: PoliteSites;
  onProgress?: (event: ScanProgressEvent) => void;
};

type ExpiryResult = { expired: number; warnings: Warning[] };

/**
 * Expire the postings this scan shows are no longer open, and only those. For each live posting the
 * scan didn't see:
 * - its company's board was read in full this run: it's no longer listed, so it's expired;
 * - its company's ATS board was crawled but the read failed or was cut short, or an incremental scan
 *   skipped the company (or its careers site) as recently crawled: left alone;
 * - its source was down this run (a failed feed, the directory, the shared feed) and it was fetched
 *   within `FEED_OUTAGE_GRACE_DAYS`: left alone;
 * - anything else (a company no longer listed in the directory, a role dropped from a feed) gets a
 *   liveness re-check and is expired only when that confirms it's gone.
 * A scoped retry only expires from its own complete reads. Returns how many postings were expired,
 * and a warning when the re-checks look broken.
 */
async function expireClosedPostings(
  repo: ScanStore,
  scanId: number,
  ctx: ExpiryContext,
): Promise<ExpiryResult> {
  const notSeen = await repo.listLivePostingsNotSeen(scanId);
  if (notSeen.length === 0) return { expired: 0, warnings: [] };
  const crawled = new Set(ctx.companies.map((c) => makeCompanyId(c.careersUrl)));
  // Fresh companies the user tracks are crawled anyway, so only the rest were skipped.
  const skipped = new Set(
    [...(ctx.freshCareersUrls ?? [])]
      .map((url) => makeCompanyId(url))
      .filter((id) => !crawled.has(id)),
  );
  const holdSince = Date.now() - FEED_OUTAGE_GRACE_DAYS * DAY_MS;

  const delisted: string[] = [];
  const toRecheck: JobPosting[] = [];
  for (const posting of notSeen) {
    const fromBoard = isBoardSource(posting.source);
    const companyId = posting.companyId;
    if (fromBoard && companyId !== undefined && ctx.completeCompanyIds.has(companyId)) {
      delisted.push(posting.id);
      continue;
    }
    if (ctx.scope === "retry") continue;
    // A board that was crawled but not read in full (it failed or was cut short) can't say the
    // posting is gone, and a board re-check would hit the same board. Postings with no board
    // re-check (a rendered careers page, Workday, UKG, Phenom) get the URL re-check below instead,
    // which reads a different endpoint.
    const crawledBoard =
      companyId !== undefined &&
      Object.hasOwn(connectorBySource, posting.source) &&
      crawled.has(companyId);
    if (fromBoard && companyId !== undefined && (crawledBoard || skipped.has(companyId))) continue;
    // So are the job pages of a careers site it skipped: their re-checks are spaced requests, which
    // would cost the scan (and the site) what skipping the company saved.
    if (posting.source === SITEMAP_SOURCE && companyId !== undefined && skipped.has(companyId)) {
      continue;
    }
    const sourceDown =
      ctx.failedFeedSources.has(posting.source) || (ctx.mainSourceFailed && fromBoard);
    if (sourceDown && posting.fetchedAt.getTime() >= holdSince) continue;
    toRecheck.push(posting);
  }

  let expired = 0;
  for (const id of delisted) if (await repo.markPostingExpired(id)) expired += 1;
  const rechecked = await recheckLiveness(repo, toRecheck, ctx);
  return { expired: expired + rechecked.expired, warnings: rechecked.warnings };
}

/**
 * Re-fetch the liveness of the given unseen postings and expire the ones confirmed gone. Bounded by
 * a small concurrency cap (tighter for Workday and per-URL checks); a failed or inconclusive
 * re-check ("unknown") leaves the posting open.
 */
async function recheckLiveness(
  repo: ScanStore,
  candidates: JobPosting[],
  ctx: Pick<ExpiryContext, "fetcher" | "politeSites" | "onProgress">,
): Promise<ExpiryResult> {
  const { fetcher, politeSites, onProgress } = ctx;
  if (candidates.length === 0) return { expired: 0, warnings: [] };
  onProgress?.({ kind: "recheck", total: candidates.length });

  // Group by board (source + company) so each ATS feed is fetched once, not once per stale posting.
  // A pack board's postings are re-checked apart: one board, many employers.
  const groups = new Map<string, { source: string; company: string; postings: JobPosting[] }>();
  const packBoards = new Map<string, JobPosting[]>();
  for (const posting of candidates) {
    if (isPackBoardSource(posting.source)) {
      const board = packBoards.get(posting.source);
      if (board) board.push(posting);
      else packBoards.set(posting.source, [posting]);
      continue;
    }
    const key = `${posting.source}\u0000${posting.company}`;
    const group = groups.get(key);
    if (group) group.postings.push(posting);
    else groups.set(key, { source: posting.source, company: posting.company, postings: [posting] });
  }

  // Workday pages that loaded, and how many of them said whether their job is posted.
  const workdayPages = { read: 0, answered: 0 };
  const expireIfGone = async (posting: JobPosting, signal: LivenessSignal | undefined) =>
    signal !== undefined &&
    detectLiveness(signal) === "expired" &&
    (await repo.markPostingExpired(posting.id));

  // A pack board's job pages are re-checked one at a time, a second apart, and at most
  // PACK_BOARD_RECHECKS_PER_SCAN of them (oldest first; the rest stay open for later scans). A 403
  // or 429 ends that board's re-checks for this scan.
  const boardCounts = Promise.all(
    [...packBoards.values()].map(async (postings) => {
      const due = [...postings]
        .sort((a, b) => a.fetchedAt.getTime() - b.fetchedAt.getTime())
        .slice(0, PACK_BOARD_RECHECKS_PER_SCAN);
      let expired = 0;
      for (const [index, posting] of due.entries()) {
        if (index > 0) await sleep(PACK_BOARD_RECHECK_SPACING_MS);
        const signal = await fetchLivenessSignal(posting, { fetcher });
        if (signal.kind === "http" && (signal.statusCode === 403 || signal.statusCode === 429)) {
          break;
        }
        if (await expireIfGone(posting, signal)) expired += 1;
      }
      return expired;
    }),
  );

  const limit = pLimit(RECHECK_CONCURRENCY);
  const tightLimit = pLimit(RECHECK_TIGHT_CONCURRENCY);
  const groupCounts = Promise.all(
    [...groups.values()].map((group) => {
      const tight = group.source === "workday" || !Object.hasOwn(connectorBySource, group.source);
      return (tight ? tightLimit : limit)(async () => {
        const signals = await fetchLivenessSignalsForBoard(
          group.source,
          group.company,
          group.postings,
          { fetcher, politeSites },
        );
        let expired = 0;
        for (const posting of group.postings) {
          const signal = signals.get(posting.id);
          if (
            posting.source === "workday" &&
            signal?.kind === "http" &&
            signal.statusCode === 200
          ) {
            workdayPages.read += 1;
            if (workdayPostingAvailable(signal.bodyText) !== undefined) workdayPages.answered += 1;
          }
          if (await expireIfGone(posting, signal)) expired += 1;
        }
        return expired;
      });
    }),
  );
  // Awaited together, so a failure in either reaches the caller instead of going unhandled.
  const [boardExpired, groupExpired] = await Promise.all([boardCounts, groupCounts]);
  const expired = [...boardExpired, ...groupExpired].reduce((total, count) => total + count, 0);
  // Without that flag every closed Workday job reads as open, so say when Workday seems to have
  // dropped or renamed it. A few pages without one prove nothing.
  const flagGone = workdayPages.answered === 0 && workdayPages.read >= WORKDAY_FLAG_MIN_PAGES;
  const warnings = flagGone
    ? [
        {
          source: "workday",
          message: `none of ${workdayPages.read} job pages said whether the job is still posted, so closed jobs may stay listed`,
        },
      ]
    : [];
  return { expired, warnings };
}

function usd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/** A human-readable plan/summary for a `score` run (dry-run preview or post-run report). */
export function formatScorePlan(
  outcome: ScoreOutcome,
  opts: { remoteOnly: boolean; limit: number; triageLimit: number; dryRun: boolean },
): string {
  const { counts, estimate } = outcome;
  const lines = [
    style.bold(opts.dryRun ? "Score plan (dry run)" : "Score run"),
    `  In DB:              ${counts.inDb} postings`,
    `  Heuristic-gated:    ${counts.afterHeuristic}`,
    `  Remote → LLM:       ${counts.afterRemote} remain   (remote_only=${opts.remoteOnly ? "on" : "off"})`,
    ...(counts.remotePenalized > 0
      ? [
          `  Non-remote:         ${counts.remotePenalized} kept, ranked lower (penalized heuristic, no LLM)`,
        ]
      : []),
    `  Already LLM-scored: ${counts.alreadyScoredSkipped} skipped   (--rescore to re-score)`,
    `  Already dropped:    ${counts.previouslyDropped} skipped   (triage rejected them earlier)`,
    `  Triage cap (${opts.triageLimit}):  ${counts.afterCap} selected   (--triage-limit)`,
    `  Triage:             ${estimate.triageTitles} titles (${estimate.triageBatches} batch(es))   est. ~${usd(estimate.triageUsd)}`,
    `  Deep-score (max):   ${estimate.deepScores}   (--limit ${opts.limit})   est. ~${usd(estimate.deepScoreUsd)}`,
    `  Estimated total:                          ~${usd(estimate.totalUsd)}`,
  ];
  if (!opts.dryRun) {
    lines.push(`  Triage dropped:     ${counts.triageDropped}`);
    lines.push(`  Deep-scored:        ${counts.deepScored}`);
    if (outcome.abortedOnLimit) {
      lines.push(style.warn("  ! Stopped early — provider usage limit reached."));
    }
  } else {
    lines.push(style.dim("  (estimate only — no LLM calls made; rates are approximate)"));
  }
  return lines.join("\n");
}

export function listMatches(
  repo: Repository,
  minScore: number,
  log: Logger,
  opts: {
    remoteOnly?: boolean;
    country?: string;
    includeApplied?: boolean;
    onlyApplied?: boolean;
    json?: boolean;
    diag?: (message: string) => void;
  } = {},
): void {
  const scored = repo.listScoredPostings(minScore, {
    remoteOnly: opts.remoteOnly,
    country: opts.country,
    includeApplied: opts.includeApplied,
    onlyApplied: opts.onlyApplied,
  });

  if (opts.json) {
    log(JSON.stringify(toMatchJson(scored), null, 2));
    return;
  }

  if (scored.length === 0) {
    (opts.diag ?? log)(style.dim("No matches yet. Run `job-hunter scan` first."));
    return;
  }
  for (const { posting, result } of scored) {
    log(
      `${scoreBadge(result.score)} ${style.bold(posting.title)} — ${posting.company}  ${style.url(posting.url)}`,
    );
  }
}
