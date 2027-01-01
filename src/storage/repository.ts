import { existsSync } from "node:fs";
import { DocumentStore } from "@app/applications/documents";
import { ApplicationStore } from "@app/applications/store";
import { makeCompanyId } from "@app/discovery/company-id";
import {
  type CachedDescription,
  type CachedDescriptionEntry,
  DESCRIPTION_CACHE_PRUNE_DAYS,
  FINGERPRINT_SEPARATOR,
} from "@app/discovery/description-cache";
import type { ScanScope } from "@app/discovery/scan-store";
import { parseSourceCounts, type SourceCounts } from "@app/discovery/source-yield";
import { formatCredentials } from "@app/domain/licenses";
import { normalizeCareersUrl, normalizeSkill } from "@app/domain/normalize";
import type { JobPosting, MatchResult, SkillProfile } from "@app/domain/types";
import { parseCountry } from "@app/matching/location-filter";
import { resolvePostingRemote } from "@app/matching/remote-filter";
import Database from "better-sqlite3";
import { planRekey, type RekeyPlan, type RekeyRow } from "./rekey-plan";
import { INDEXES, SCHEMA } from "./schema";

/** Bump with `makePostingId`'s key so existing databases are moved onto the new ids once. */
const POSTING_ID_VERSION_KEY = "postingIdVersion";
const POSTING_ID_VERSION = "2";

/** A company referenced by its careers-page URL (the directory snapshot + diff unit). */
export type CompanyRef = { careersUrl: string; name?: string };

/** One row of the "All companies" view: every company a scan has seen, plus every tracked one. */
export type CompanyOverview = {
  careersUrl: string;
  name?: string;
  /** In the user's tracked list (always crawled, even on an incremental scan). */
  tracked: boolean;
  /** When a scan last crawled this company, as an ISO-8601 UTC timestamp; null if never crawled. */
  lastCheckedAt: string | null;
  /** Postings from this company that are still open (not expired). */
  openPostings: number;
  /** The connector source of its most recently seen open posting (e.g. "phenom"), if it has one. */
  postingSource?: string;
  /** The latest fetch failure, when the company failed on its last attempt. */
  failure: { message: string; consecutiveFailures: number } | null;
};

/** A user's disposition toward a match. */
export type UserAction = "saved" | "dismissed" | "applied";

/** A scored posting plus the user's action and whether it's expired (gone from its board). */
export type ScoredPosting = {
  posting: JobPosting;
  result: MatchResult;
  action: UserAction | null;
  expired: boolean;
};

/** Filters for `listScoredPostings`. By default expired, dismissed, and applied postings are hidden. */
export type ListMatchesOptions = {
  includeExpired?: boolean;
  includeDismissed?: boolean;
  remoteOnly?: boolean;
  country?: string;
  includeApplied?: boolean;
  onlyApplied?: boolean;
  /** Case-insensitive substring match across title, company, location, and description. */
  search?: string;
  /** Result order; best score first by default. */
  sort?: MatchSort;
};

/** Orders for `listScoredPostings`. Undated postings sort last under `posted`. */
export const MATCH_SORTS = ["score", "posted", "company"] as const;
export type MatchSort = (typeof MATCH_SORTS)[number];

const MATCH_ORDER: Record<MatchSort, string> = {
  score: "m.score DESC, p.title",
  posted: "p.posted_at IS NULL, p.posted_at DESC, m.score DESC, p.title",
  company: "p.company COLLATE NOCASE, m.score DESC, p.title",
};

/**
 * How a stored match score was produced. `heuristic-remote-penalized` marks a heuristic score that
 * already had the remote penalty applied, so a later remote-only run skips it instead of penalizing
 * it again (the penalty is applied exactly once). `heuristic-location-penalized` marks the same idea
 * for the off-country location penalty, kept distinct so each penalty's idempotency guard stays precise.
 * `triage-dropped` marks a heuristic score whose title the LLM triage rejected, so later score runs
 * don't pay to triage it again (unless `--rescore`).
 */
export type ScorerTag =
  | "heuristic"
  | "llm"
  | "heuristic-remote-penalized"
  | "heuristic-location-penalized"
  | "triage-dropped";

/** A posting eligible for LLM scoring: its heuristic score plus whether the LLM already scored it. */
export type ScoringCandidate = {
  posting: JobPosting;
  /** The current stored MatchResult for this posting (score + skills + rationale + how it was scored). */
  current: MatchResult;
  heuristicScore: number;
  scorer: ScorerTag;
  alreadyLlmScored: boolean;
};

/** A completed scan's outcome: counts plus the directory delta vs. the previous snapshot. */
export type ScanRecord = {
  id: number;
  kind: ScanScope;
  startedAt: string;
  finishedAt: string | null;
  postingsSeen: number | null;
  companiesSeen: number | null;
  newCompanies: CompanyRef[];
  removedCompanies: CompanyRef[];
};

/** Map the nullable stored scan `kind` to a known ScanScope, defaulting unknown/legacy rows to
 *  "full" — matching the column's DB default. */
function normalizeScanKind(kind: string | null): ScanScope {
  if (kind === "incremental") return "incremental";
  if (kind === "retry") return "retry";
  return "full";
}

/** Order-insensitive equality of two string lists. */
function sameSet(a: string[], b: string[]): boolean {
  const left = new Set(a);
  return left.size === new Set(b).size && b.every((x) => left.has(x));
}

/** Map the nullable stored `scorer` string to a known ScorerTag, defaulting unknown/legacy to heuristic. */
function normalizeScorerTag(scorer: string | null): ScorerTag {
  if (scorer === "llm") return "llm";
  if (scorer === "heuristic-remote-penalized") return "heuristic-remote-penalized";
  if (scorer === "heuristic-location-penalized") return "heuristic-location-penalized";
  if (scorer === "triage-dropped") return "triage-dropped";
  return "heuristic";
}

export class Repository {
  private readonly db: Database.Database;
  /** Application tracking (the jobs you've applied to), over this same database. */
  readonly applications: ApplicationStore;
  /** Documents attached to applications (notes in the DB, other files under `docsDir`). */
  readonly documents: DocumentStore;

  /**
   * @param opts.docsDir Where non-note application documents are copied (normally
   *   `<data dir>/docs`). Omitted (e.g. an in-memory test DB), only notes can be stored.
   */
  constructor(dbPath: string, opts: { today?: () => string; docsDir?: string } = {}) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(SCHEMA);
    this.migrate();
    this.documents = new DocumentStore(this.db, opts.docsDir);
    this.applications = new ApplicationStore(this.db, opts.today, (id) =>
      this.documents.removeAll(id),
    );
    // Matches marked applied before application tracking existed become applications.
    this.applications.backfillFromAppliedMatches();
  }

  /** Run `fn` inside one SQLite transaction (all-or-nothing). */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  /** The raw connection, for bulk operations that own their SQL (e.g. the jt importer). */
  get connection(): Database.Database {
    return this.db;
  }

  /**
   * Add columns introduced after a database was first created. `CREATE TABLE IF NOT EXISTS` never
   * alters an existing table, so new `postings` columns need an explicit, idempotent `ALTER` for
   * databases that predate them. Each add is guarded by the table's current columns.
   */
  private migrate(): void {
    const postingColumns = new Set(
      (this.db.prepare("PRAGMA table_info(postings)").all() as { name: string }[]).map(
        (c) => c.name,
      ),
    );
    if (!postingColumns.has("last_seen_scan")) {
      this.db.exec("ALTER TABLE postings ADD COLUMN last_seen_scan INTEGER");
    }
    if (!postingColumns.has("expired_at")) {
      this.db.exec("ALTER TABLE postings ADD COLUMN expired_at TEXT");
    }
    if (!postingColumns.has("remote")) {
      this.db.exec("ALTER TABLE postings ADD COLUMN remote INTEGER");
    }
    if (!postingColumns.has("country")) {
      this.db.exec("ALTER TABLE postings ADD COLUMN country TEXT");
    }

    const matchColumns = new Set(
      (this.db.prepare("PRAGMA table_info(match_results)").all() as { name: string }[]).map(
        (c) => c.name,
      ),
    );
    if (!matchColumns.has("scorer")) {
      this.db.exec("ALTER TABLE match_results ADD COLUMN scorer TEXT");
    }

    const scanColumns = new Set(
      (this.db.prepare("PRAGMA table_info(scans)").all() as { name: string }[]).map((c) => c.name),
    );
    if (!scanColumns.has("kind")) {
      this.db.exec("ALTER TABLE scans ADD COLUMN kind TEXT NOT NULL DEFAULT 'full'");
    }
    if (!scanColumns.has("source_counts")) {
      this.db.exec("ALTER TABLE scans ADD COLUMN source_counts TEXT");
    }
    if (!scanColumns.has("error")) {
      this.db.exec("ALTER TABLE scans ADD COLUMN error TEXT");
    }

    const companyColumns = new Set(
      (this.db.prepare("PRAGMA table_info(companies)").all() as { name: string }[]).map(
        (c) => c.name,
      ),
    );
    if (!companyColumns.has("id")) {
      this.db.exec("ALTER TABLE companies ADD COLUMN id TEXT");
    }
    if (!postingColumns.has("company_id")) {
      this.db.exec("ALTER TABLE postings ADD COLUMN company_id TEXT");
    }
    const failedLeadColumns = new Set(
      (this.db.prepare("PRAGMA table_info(failed_leads)").all() as { name: string }[]).map(
        (c) => c.name,
      ),
    );
    if (!failedLeadColumns.has("company_id")) {
      this.db.exec("ALTER TABLE failed_leads ADD COLUMN company_id TEXT");
    }

    // Backfill the two columns fully derivable from careers_url, before the (non-unique) index on
    // companies.id is created below. companies.id is intentionally NON-unique: distinct careers_url
    // rows can normalize to the same companyId (case/trailing-slash/query-string near-duplicates),
    // so one id legitimately maps to several careers_url rows.
    const companiesNeedingId = this.db
      .prepare("SELECT careers_url FROM companies WHERE id IS NULL")
      .all() as { careers_url: string }[];
    const setCompanyId = this.db.prepare("UPDATE companies SET id = ? WHERE careers_url = ?");
    const backfillCompanies = this.db.transaction((rows: { careers_url: string }[]) => {
      for (const row of rows) setCompanyId.run(makeCompanyId(row.careers_url), row.careers_url);
    });
    backfillCompanies(companiesNeedingId);

    const leadsNeedingId = this.db
      .prepare("SELECT careers_url FROM failed_leads WHERE company_id IS NULL")
      .all() as { careers_url: string }[];
    const setLeadCompanyId = this.db.prepare(
      "UPDATE failed_leads SET company_id = ? WHERE careers_url = ?",
    );
    const backfillLeads = this.db.transaction((rows: { careers_url: string }[]) => {
      for (const row of rows) setLeadCompanyId.run(makeCompanyId(row.careers_url), row.careers_url);
    });
    backfillLeads(leadsNeedingId);

    // Re-derive country for legacy postings the improved parser can now resolve. Only rows with a
    // NULL country and a non-empty location are considered; genuinely-unknown locations stay NULL.
    // Idempotent: once a row's country is set it no longer matches `country IS NULL`.
    const postingsNeedingCountry = this.db
      .prepare(
        "SELECT id, location FROM postings WHERE country IS NULL AND location IS NOT NULL AND location != ''",
      )
      .all() as { id: string; location: string }[];
    const setPostingCountry = this.db.prepare("UPDATE postings SET country = ? WHERE id = ?");
    const backfillCountries = this.db.transaction((rows: { id: string; location: string }[]) => {
      for (const row of rows) {
        const country = parseCountry(row.location);
        if (country !== undefined) setPostingCountry.run(country, row.id);
      }
    });
    backfillCountries(postingsNeedingCountry);

    // Drop a pre-existing UNIQUE idx_companies_id from the initial (buggy) companyId release: it
    // fails to build on any DB whose companies table holds careers_url near-duplicates that share a
    // companyId. Dropping it lets the non-unique index in INDEXES take its place. Harmless when the
    // index is absent or already non-unique.
    this.db.exec("DROP INDEX IF EXISTS idx_companies_id");

    // Create indexes now that every referenced column is guaranteed to exist (above + base schema)
    // and the companies.id backfill above has populated ids.
    this.db.exec(INDEXES);
    this.rekeyPostings();
  }

  /**
   * Move stored postings onto the current `makePostingId` (once per id version, recorded in the
   * `postingIdVersion` setting). Each job's kept row takes its new id along with its score,
   * saved/applied state and application. A duplicate row of the same job keeps its old id and is
   * marked expired, and hands its score, state and application to the kept row where that row has
   * none (a Claude score replaces a keyword one; an application, with its "applied" mark, replaces
   * a plain save). No posting is deleted, and a duplicate keeps whatever wasn't moved.
   */
  private rekeyPostings(): void {
    if (this.getSetting(POSTING_ID_VERSION_KEY) === POSTING_ID_VERSION) return;
    const rows = (
      this.db
        .prepare(
          `SELECT id, url, title, source, expired_at AS expiredAt, fetched_at AS fetchedAt
           FROM postings`,
        )
        .all() as RekeyRow[]
    ).map((row) => ({ ...row, expiredAt: row.expiredAt ?? null }));
    const plan = planRekey(rows);
    if (plan.renames.length + plan.duplicates.length > 0) this.backupBeforeRekey();

    const now = new Date().toISOString();

    // Ids are renamed in the referencing tables in the same transaction, so the foreign keys hold
    // again by the end; SQLite only allows switching the check off outside a transaction.
    this.db.pragma("foreign_keys = OFF");
    try {
      this.applyRekey(plan, now);
    } finally {
      this.db.pragma("foreign_keys = ON");
    }
  }

  /**
   * Copy an on-disk database to `<file>.before-posting-ids-v<N>` before its ids are rewritten, so
   * a bad migration can be undone by hand. Skipped for in-memory databases and if the copy exists.
   */
  private backupBeforeRekey(): void {
    const file = this.db.name;
    if (!file || file === ":memory:") return;
    const backup = `${file}.before-posting-ids-v${POSTING_ID_VERSION}`;
    if (existsSync(backup)) return;
    this.db.prepare("VACUUM INTO ?").run(backup);
  }

  private applyRekey(plan: RekeyPlan, now: string): void {
    const renamePosting = this.db.prepare("UPDATE postings SET id = ? WHERE id = ?");
    const moveMatch = this.db.prepare(
      "UPDATE match_results SET posting_id = ? WHERE posting_id = ?",
    );
    const moveAction = this.db.prepare(
      "UPDATE user_actions SET posting_id = ? WHERE posting_id = ?",
    );
    const moveApplication = this.db.prepare(
      "UPDATE applications SET posting_id = ? WHERE posting_id = ?",
    );
    const expire = this.db.prepare(
      "UPDATE postings SET expired_at = COALESCE(expired_at, ?) WHERE id = ?",
    );
    const scorerOf = this.db.prepare("SELECT scorer FROM match_results WHERE posting_id = ?");
    const dropMatch = this.db.prepare("DELETE FROM match_results WHERE posting_id = ?");
    const hasAction = this.db.prepare("SELECT 1 FROM user_actions WHERE posting_id = ?");
    const dropAction = this.db.prepare("DELETE FROM user_actions WHERE posting_id = ?");
    const hasApplication = this.db.prepare("SELECT 1 FROM applications WHERE posting_id = ?");
    this.db.transaction(() => {
      for (const { from, to } of plan.renames) {
        renamePosting.run(to, from);
        moveMatch.run(to, from);
        moveAction.run(to, from);
        moveApplication.run(to, from);
      }
      for (const { id, keptId } of plan.duplicates) {
        expire.run(now, id);
        const kept = scorerOf.get(keptId) as { scorer: string | null } | undefined;
        const duplicate = scorerOf.get(id) as { scorer: string | null } | undefined;
        if (duplicate && (!kept || (duplicate.scorer === "llm" && kept.scorer !== "llm"))) {
          dropMatch.run(keptId);
          moveMatch.run(keptId, id);
        }
        // An application and its "applied" mark travel together, and win over a plain save.
        if (hasApplication.get(id) && !hasApplication.get(keptId)) {
          dropAction.run(keptId);
          moveAction.run(keptId, id);
          moveApplication.run(keptId, id);
        } else if (!hasAction.get(keptId)) {
          moveAction.run(keptId, id);
        }
      }
      this.setSetting(POSTING_ID_VERSION_KEY, POSTING_ID_VERSION);
    })();
  }

  /**
   * Append a profile version. When the skills or role keywords changed, forget earlier triage
   * rejections: they were judged against the old profile, so the next score run triages them again.
   */
  saveProfile(profile: SkillProfile): number {
    const previous = this.getLatestProfile();
    const changed =
      previous === undefined ||
      !sameSet(previous.skills, profile.skills) ||
      !sameSet(previous.roleKeywords, profile.roleKeywords) ||
      formatCredentials(previous.credentials ?? []) !==
        formatCredentials(profile.credentials ?? []);
    const insert = this.db.transaction(() => {
      const info = this.db
        .prepare("INSERT INTO profiles (data) VALUES (?)")
        .run(JSON.stringify(profile));
      if (changed) this.clearTriageDropped();
      return Number(info.lastInsertRowid);
    });
    return insert();
  }

  /**
   * Forget earlier triage rejections so the next score run triages those postings again. Called
   * when what the triage was judged against changes: the profile's skills or role keywords, or the
   * field packs. Claude scores are left alone (use Re-score for those).
   */
  clearTriageDropped(): void {
    this.db
      .prepare("UPDATE match_results SET scorer = 'heuristic' WHERE scorer = 'triage-dropped'")
      .run();
  }

  /** The most recently saved profile, or undefined if none has been built yet. */
  getLatestProfile(): SkillProfile | undefined {
    const row = this.db.prepare("SELECT data FROM profiles ORDER BY id DESC LIMIT 1").get() as
      | { data: string }
      | undefined;
    return row ? (JSON.parse(row.data) as SkillProfile) : undefined;
  }

  /** The stored description of each of these postings that's in the database, by posting id. */
  getPostingDescriptions(ids: readonly string[]): Map<string, string> {
    const found = new Map<string, string>();
    const select = this.db.prepare("SELECT description FROM postings WHERE id = ?");
    for (const id of ids) {
      const row = select.get(id) as { description: string } | undefined;
      if (row) found.set(id, row.description);
    }
    return found;
  }

  /**
   * Upsert a posting. When `scanId` is given, stamp it as last seen by that scan and clear any
   * prior expiry — so a posting that reappears after vanishing is revived rather than left expired.
   */
  savePosting(posting: JobPosting, scanId: number | null = null): void {
    this.db
      .prepare(
        `INSERT INTO postings
           (id, company, title, url, source, description, location, remote, country, company_id,
            posted_at, fetched_at, last_seen_scan, expired_at)
         VALUES (@id, @company, @title, @url, @source, @description, @location, @remote, @country,
            @companyId, @postedAt, @fetchedAt, @scanId, NULL)
         ON CONFLICT(id) DO UPDATE SET
           company = excluded.company,
           title = excluded.title,
           url = excluded.url,
           source = excluded.source,
           description = excluded.description,
           location = excluded.location,
           remote = excluded.remote,
           country = excluded.country,
           company_id = excluded.company_id,
           posted_at = excluded.posted_at,
           fetched_at = excluded.fetched_at,
           last_seen_scan = COALESCE(excluded.last_seen_scan, postings.last_seen_scan),
           -- Reviving a reappeared posting only when this save belongs to a scan.
           expired_at = CASE WHEN excluded.last_seen_scan IS NULL THEN postings.expired_at ELSE NULL END`,
      )
      .run({
        id: posting.id,
        company: posting.company,
        title: posting.title,
        url: posting.url,
        source: posting.source,
        description: posting.description,
        location: posting.location ?? null,
        remote: posting.remote === undefined ? null : posting.remote ? 1 : 0,
        country: posting.country ?? null,
        companyId: posting.companyId ?? null,
        postedAt: posting.postedAt?.toISOString() ?? null,
        fetchedAt: posting.fetchedAt.toISOString(),
        scanId,
      });
  }

  saveMatchResult(postingId: string, result: MatchResult, scorer: ScorerTag = "heuristic"): void {
    this.db
      .prepare(
        `INSERT INTO match_results (posting_id, score, matched_skills, missing_skills, rationale, scorer)
         VALUES (@postingId, @score, @matched, @missing, @rationale, @scorer)
         ON CONFLICT(posting_id) DO UPDATE SET
           score = excluded.score,
           matched_skills = excluded.matched_skills,
           missing_skills = excluded.missing_skills,
           rationale = excluded.rationale,
           scorer = excluded.scorer`,
      )
      .run({
        postingId,
        score: result.score,
        matched: JSON.stringify(result.matchedSkills),
        missing: JSON.stringify(result.missingSkills),
        rationale: result.rationale ?? null,
        scorer,
      });
  }

  /**
   * Save a scan-time heuristic score without clobbering later pipeline work: an LLM score is left
   * untouched, and a `triage-dropped` row gets the fresh heuristic score but keeps its tag (so it
   * isn't re-triaged). Penalized rows are refreshed as plain heuristic rows, and the next score run
   * re-applies the penalty once to the fresh score.
   */
  saveHeuristicResult(postingId: string, result: MatchResult): void {
    this.db
      .prepare(
        `INSERT INTO match_results (posting_id, score, matched_skills, missing_skills, rationale, scorer)
         VALUES (@postingId, @score, @matched, @missing, @rationale, 'heuristic')
         ON CONFLICT(posting_id) DO UPDATE SET
           score = excluded.score,
           matched_skills = excluded.matched_skills,
           missing_skills = excluded.missing_skills,
           rationale = excluded.rationale,
           scorer = CASE WHEN match_results.scorer = 'triage-dropped'
                         THEN 'triage-dropped' ELSE 'heuristic' END
         WHERE match_results.scorer IS NOT 'llm'`,
      )
      .run({
        postingId,
        score: result.score,
        matched: JSON.stringify(result.matchedSkills),
        missing: JSON.stringify(result.missingSkills),
        rationale: result.rationale ?? null,
      });
  }

  /**
   * Scored postings (joined with their match result + any saved/dismissed action), highest score
   * first. Postings expired by a later scan are excluded unless `includeExpired`; dismissed ones are
   * excluded unless `includeDismissed`.
   */
  listScoredPostings(minScore = 0, opts: ListMatchesOptions = {}): ScoredPosting[] {
    // A specific country also keeps unknown-country (NULL) postings, so a posting whose location
    // couldn't be parsed is never silently dropped from a filtered view — it stays visible and the
    // UI flags it as unknown. (Mirrors the remote filter's blank=remote "don't drop unknowns" rule.)
    const countrySql =
      opts.country !== undefined ? " AND (p.country = ? COLLATE NOCASE OR p.country IS NULL)" : "";

    // Free-text search across the fields shown on a match card plus the full description. NOCASE is
    // applied per-column (not once after the group) so every LIKE is case-insensitive, and each LIKE
    // gets its own `%term%` param. An empty/whitespace term is treated as no filter.
    const searchTerm = opts.search?.trim();
    const searchSql = searchTerm
      ? " AND (p.title LIKE ? COLLATE NOCASE OR p.company LIKE ? COLLATE NOCASE" +
        " OR p.location LIKE ? COLLATE NOCASE OR p.description LIKE ? COLLATE NOCASE)"
      : "";

    // Build positional params as a plain array — no tuple assertion needed. minScore is always first;
    // each subsequent clause pushes its params in the order the clause appears in the SQL string.
    const params: (string | number)[] = [minScore];
    if (opts.country !== undefined) params.push(opts.country);
    if (searchTerm) {
      const like = `%${searchTerm}%`;
      params.push(like, like, like, like);
    }

    // Action visibility. onlyApplied is an explicit "show me what I applied to" view and overrides
    // the default hides. Otherwise dismissed and applied are each hidden unless their include flag is
    // set. Every clause keeps the `ua.action IS NULL` guard so a no-action posting always shows.
    let actionSql: string;
    if (opts.onlyApplied) {
      actionSql = " AND ua.action = 'applied'";
    } else {
      const hideDismissed = opts.includeDismissed
        ? ""
        : " AND (ua.action IS NULL OR ua.action != 'dismissed')";
      const hideApplied = opts.includeApplied
        ? ""
        : " AND (ua.action IS NULL OR ua.action != 'applied')";
      actionSql = `${hideDismissed}${hideApplied}`;
    }

    // The "Applied" view answers "what did I apply to?" — that intent spans postings that have since
    // expired (the board closed, but your application stands), so onlyApplied shows expired roles too
    // (MatchCard already marks them with the expired badge). Otherwise expired hides unless asked for.
    const hideExpired = opts.includeExpired || opts.onlyApplied ? "" : " AND p.expired_at IS NULL";

    const rows = this.db
      .prepare(
        `SELECT p.id, p.company, p.title, p.url, p.source, p.description, p.location,
                p.remote, p.country,
                p.posted_at, p.fetched_at, p.expired_at,
                m.score, m.matched_skills, m.missing_skills, m.rationale,
                ua.action
         FROM match_results m
         JOIN postings p ON p.id = m.posting_id
         LEFT JOIN user_actions ua ON ua.posting_id = p.id
         WHERE m.score >= ?${hideExpired}${actionSql}${countrySql}${searchSql}
         ORDER BY ${MATCH_ORDER[opts.sort ?? "score"]}`,
      )
      .all(...params) as {
      id: string;
      company: string;
      title: string;
      url: string;
      source: string;
      description: string;
      location: string | null;
      remote: number | null;
      country: string | null;
      posted_at: string | null;
      fetched_at: string;
      expired_at: string | null;
      score: number;
      matched_skills: string;
      missing_skills: string;
      rationale: string | null;
      action: UserAction | null;
    }[];

    // Resolve "remote" once per row (structured flag wins, else the location regex) and reuse the
    // value for both the remoteOnly filter and the on-the-wire value. The filter runs in JS, not SQL,
    // because resolvePostingRemote's fallback semantics can't be expressed faithfully in SQL.
    const resolved = rows.map((row) => ({
      row,
      remote: resolvePostingRemote({
        remote: row.remote == null ? undefined : row.remote === 1,
        location: row.location ?? undefined,
      }),
    }));
    const filtered = opts.remoteOnly ? resolved.filter((r) => r.remote) : resolved;

    return filtered.map(({ row, remote }) => ({
      posting: {
        id: row.id,
        company: row.company,
        title: row.title,
        url: row.url,
        source: row.source,
        description: row.description,
        ...(row.location ? { location: row.location } : {}),
        // Resolved remote on the wire — the client always receives a definitive boolean; the stored
        // column stays raw.
        remote,
        ...(row.country ? { country: row.country } : {}),
        ...(row.posted_at ? { postedAt: new Date(row.posted_at) } : {}),
        fetchedAt: new Date(row.fetched_at),
      },
      result: {
        score: row.score,
        matchedSkills: JSON.parse(row.matched_skills) as string[],
        missingSkills: JSON.parse(row.missing_skills) as string[],
        ...(row.rationale ? { rationale: row.rationale } : {}),
      },
      action: row.action,
      expired: row.expired_at !== null,
    }));
  }

  /**
   * Record a saved/dismissed/applied action for a posting (one per posting; re-setting replaces
   * it). Marking a posting applied also opens an application for it; moving it off "applied"
   * releases that application (deleted only if untouched — see `ApplicationStore.releasePosting`).
   */
  setUserAction(postingId: string, action: UserAction): void {
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO user_actions (posting_id, action)
           VALUES (?, ?)
           ON CONFLICT(posting_id) DO UPDATE SET action = excluded.action, updated_at = datetime('now')`,
        )
        .run(postingId, action);
      if (action === "applied") this.applications.ensureForPosting(postingId);
      else this.applications.releasePosting(postingId);
    });
  }

  /** Clear any action for a posting (releasing its application, if any); returns whether one was removed. */
  clearUserAction(postingId: string): boolean {
    return this.transaction(() => {
      const removed =
        this.db.prepare("DELETE FROM user_actions WHERE posting_id = ?").run(postingId).changes > 0;
      this.applications.releasePosting(postingId);
      return removed;
    });
  }

  /**
   * Idempotent upsert of the seeded skill dictionary; re-seeding never duplicates. Names are
   * normalized (see `normalizeSkill`) so casing variants update one row instead of the `PRIMARY KEY`
   * admitting a near-duplicate.
   */
  seedSkills(skills: { name: string; category: string }[]): void {
    const insert = this.db.prepare(
      `INSERT INTO skills (name, category, source) VALUES (@name, @category, 'open-taxonomy')
       ON CONFLICT(name) DO UPDATE SET category = excluded.category`,
    );
    const insertMany = this.db.transaction((rows: { name: string; category: string }[]) => {
      for (const row of rows) {
        insert.run({ name: normalizeSkill(row.name), category: row.category });
      }
    });
    insertMany(skills);
  }

  /** Normalized skill names from the seeded dictionary; empty when unseeded. */
  getSkillDictionary(): string[] {
    const rows = this.db.prepare("SELECT name FROM skills ORDER BY name").all() as {
      name: string;
    }[];
    return rows.map((row) => row.name);
  }

  /** Full dictionary entries (name + category), name-sorted, for the management UI. */
  listSkills(): { name: string; category: string }[] {
    const rows = this.db.prepare("SELECT name, category FROM skills ORDER BY name").all() as {
      name: string;
      category: string | null;
    }[];
    return rows.map((row) => ({ name: row.name, category: row.category ?? "other" }));
  }

  /**
   * Upsert a single dictionary skill (tagged as user-added); updates the category on conflict. The
   * name is normalized (see `normalizeSkill`) so casing variants update the existing row instead of
   * the `PRIMARY KEY` admitting a near-duplicate.
   */
  addSkill(name: string, category: string): void {
    const skill = normalizeSkill(name);
    this.transaction(() => {
      // A name is either a skill or an alias, never both: promoting an alias drops it.
      this.db.prepare("DELETE FROM skill_aliases WHERE alias = ?").run(skill);
      this.db
        .prepare(
          `INSERT INTO skills (name, category, source) VALUES (?, ?, 'user')
           ON CONFLICT(name) DO UPDATE SET category = excluded.category`,
        )
        .run(skill, category);
    });
  }

  /** Remove a dictionary skill (and its aliases) by name; returns whether a row was deleted. */
  removeSkill(name: string): boolean {
    const skill = normalizeSkill(name);
    return this.transaction(() => {
      this.db.prepare("DELETE FROM skill_aliases WHERE skill = ?").run(skill);
      return this.db.prepare("DELETE FROM skills WHERE name = ?").run(skill).changes > 0;
    });
  }

  /** Every alias with the skill it stands for, alias-sorted. */
  listSkillAliases(): { alias: string; skill: string }[] {
    return this.db.prepare("SELECT alias, skill FROM skill_aliases ORDER BY alias").all() as {
      alias: string;
      skill: string;
    }[];
  }

  /** Alias → canonical skill, for the extractor. */
  getSkillAliasMap(): Map<string, string> {
    return new Map(this.listSkillAliases().map((a) => [a.alias, a.skill]));
  }

  /**
   * Upsert an alias for a dictionary skill. Both names are normalized. Throws when the skill isn't
   * in the dictionary or the alias is itself a dictionary skill (it would shadow it).
   */
  addSkillAlias(alias: string, skill: string, source: "user" | "open-taxonomy" = "user"): void {
    const a = normalizeSkill(alias);
    const s = normalizeSkill(skill);
    if (!a || a === s) throw new Error("alias must differ from the skill");
    const exists = (name: string) =>
      this.db.prepare("SELECT 1 FROM skills WHERE name = ?").get(name) !== undefined;
    if (!exists(s)) throw new Error(`"${s}" is not in the skill dictionary`);
    if (exists(a)) throw new Error(`"${a}" is already a dictionary skill`);
    this.db
      .prepare(
        `INSERT INTO skill_aliases (alias, skill, source) VALUES (?, ?, ?)
         ON CONFLICT(alias) DO UPDATE SET skill = excluded.skill, source = excluded.source`,
      )
      .run(a, s, source);
  }

  /** Remove an alias; returns whether a row was deleted. */
  removeSkillAlias(alias: string): boolean {
    return (
      this.db.prepare("DELETE FROM skill_aliases WHERE alias = ?").run(normalizeSkill(alias))
        .changes > 0
    );
  }

  /**
   * Insert skills and aliases that aren't there yet, leaving existing rows (and the user's edits)
   * alone. Used to add curated dictionary entries to an existing database.
   */
  insertMissingSkills(
    skills: { name: string; category: string }[],
    aliases: { alias: string; skill: string }[],
  ): void {
    this.transaction(() => {
      const insertSkill = this.db.prepare(
        `INSERT INTO skills (name, category, source) VALUES (?, ?, 'open-taxonomy')
         ON CONFLICT(name) DO NOTHING`,
      );
      for (const s of skills) insertSkill.run(normalizeSkill(s.name), s.category);
      const insertAlias = this.db.prepare(
        `INSERT INTO skill_aliases (alias, skill, source)
         SELECT ?, ?, 'open-taxonomy'
         WHERE EXISTS (SELECT 1 FROM skills WHERE name = ?)
           AND NOT EXISTS (SELECT 1 FROM skills WHERE name = ?)
         ON CONFLICT(alias) DO NOTHING`,
      );
      for (const a of aliases) {
        const alias = normalizeSkill(a.alias);
        const skill = normalizeSkill(a.skill);
        insertAlias.run(alias, skill, skill, alias);
      }
    });
  }

  /**
   * Upsert a user-tracked company by careers URL; re-adding updates the name. The URL is stored
   * normalized (see `normalizeCareersUrl`) so case/trailing-slash/query-string variants of the same
   * URL update the existing row instead of the `PRIMARY KEY` silently admitting a near-duplicate.
   */
  addTrackedCompany(careersUrl: string, name?: string): void {
    this.db
      .prepare(
        `INSERT INTO tracked_companies (careers_url, name) VALUES (?, ?)
         ON CONFLICT(careers_url) DO UPDATE SET name = excluded.name`,
      )
      .run(normalizeCareersUrl(careersUrl), name ?? null);
  }

  listTrackedCompanies(): { careersUrl: string; name?: string }[] {
    const rows = this.db
      .prepare("SELECT careers_url, name FROM tracked_companies ORDER BY added_at, careers_url")
      .all() as { careers_url: string; name: string | null }[];
    return rows.map((row) => ({
      careersUrl: row.careers_url,
      ...(row.name ? { name: row.name } : {}),
    }));
  }

  /** `DescriptionCache`: cached job descriptions for the given job URLs. */
  getDescriptions(urls: readonly string[]): Map<string, CachedDescription> {
    const found = new Map<string, CachedDescription>();
    const select = this.db.prepare(
      "SELECT url, fingerprint, description, fetched_at FROM description_cache WHERE url = ?",
    );
    for (const url of urls) {
      const row = select.get(url) as
        | { url: string; fingerprint: string; description: string; fetched_at: string }
        | undefined;
      if (row) {
        found.set(row.url, {
          // Entries saved before the separator changed from NUL still match, so they aren't refetched.
          fingerprint: row.fingerprint.replaceAll("\0", FINGERPRINT_SEPARATOR),
          description: row.description,
          fetchedAt: new Date(row.fetched_at),
        });
      }
    }
    return found;
  }

  /** `DescriptionCache`: upsert entries and prune ones not refreshed in the prune window. */
  putDescriptions(entries: readonly CachedDescriptionEntry[]): void {
    const upsert = this.db.prepare(
      `INSERT INTO description_cache (url, fingerprint, description, fetched_at)
       VALUES (@url, @fingerprint, @description, @fetchedAt)
       ON CONFLICT(url) DO UPDATE SET
         fingerprint = excluded.fingerprint,
         description = excluded.description,
         fetched_at = excluded.fetched_at`,
    );
    const cutoff = new Date(Date.now() - DESCRIPTION_CACHE_PRUNE_DAYS * 86_400_000).toISOString();
    this.db.transaction(() => {
      for (const e of entries) {
        upsert.run({ ...e, fetchedAt: e.fetchedAt.toISOString() });
      }
      this.db.prepare("DELETE FROM description_cache WHERE fetched_at < ?").run(cutoff);
    })();
  }

  /**
   * Careers URLs of companies scanned within the last `freshnessHours`. An incremental scan uses
   * this to skip re-crawling companies that are still fresh. Returns `[]` when `freshnessHours <= 0`
   * so a zero/negative window disables skipping entirely (an incremental scan then behaves like full).
   */
  listFreshCompanyUrls(freshnessHours: number): string[] {
    if (freshnessHours <= 0) return [];
    const rows = this.db
      .prepare(
        `SELECT careers_url FROM companies
         WHERE last_seen_at IS NOT NULL
           AND last_seen_at >= datetime('now', ?)`,
      )
      .all(`-${freshnessHours} hours`) as { careers_url: string }[];
    return rows.map((r) => r.careers_url);
  }

  /**
   * Every company the engine knows about: each one a scan has crawled (the `companies` snapshot
   * table) merged with the user's tracked list, which may hold companies no scan has reached yet.
   * Each row carries its open-posting count and its latest failure, so one query answers "what is
   * being searched, and how is each one doing". Sorted by display name, case-insensitively.
   */
  listAllCompanies(): CompanyOverview[] {
    const rows = this.db
      .prepare(
        `WITH urls AS (
           SELECT careers_url FROM companies
           UNION
           SELECT careers_url FROM tracked_companies
         )
         SELECT
           u.careers_url,
           COALESCE(t.name, c.name, f.company) AS name,
           t.careers_url IS NOT NULL AS tracked,
           c.last_seen_at,
           (SELECT COUNT(*) FROM postings p
              WHERE p.company_id = COALESCE(c.id, f.company_id) AND p.expired_at IS NULL) AS open_postings,
           (SELECT p.source FROM postings p
              WHERE p.company_id = COALESCE(c.id, f.company_id) AND p.expired_at IS NULL
              ORDER BY p.last_seen_scan IS NULL, p.last_seen_scan DESC, p.id LIMIT 1) AS posting_source,
           f.message AS failure_message,
           f.consecutive_failures
         FROM urls u
         LEFT JOIN companies c ON c.careers_url = u.careers_url
         LEFT JOIN tracked_companies t ON t.careers_url = u.careers_url
         LEFT JOIN failed_leads f ON f.careers_url = u.careers_url
         ORDER BY LOWER(COALESCE(t.name, c.name, f.company, u.careers_url)), u.careers_url`,
      )
      .all() as {
      careers_url: string;
      name: string | null;
      tracked: number;
      last_seen_at: string | null;
      open_postings: number;
      posting_source: string | null;
      failure_message: string | null;
      consecutive_failures: number | null;
    }[];
    return rows.map((row) => ({
      careersUrl: row.careers_url,
      ...(row.name ? { name: row.name } : {}),
      tracked: row.tracked === 1,
      // SQLite's datetime('now') is UTC without a zone ("2026-11-24 16:31:00"); a browser parses
      // that bare form as local time, so hand clients an explicit ISO-8601 UTC timestamp.
      lastCheckedAt: row.last_seen_at ? `${row.last_seen_at.replace(" ", "T")}Z` : null,
      openPostings: row.open_postings,
      ...(row.posting_source ? { postingSource: row.posting_source } : {}),
      failure:
        row.failure_message !== null
          ? { message: row.failure_message, consecutiveFailures: row.consecutive_failures ?? 1 }
          : null,
    }));
  }

  /** Remove a tracked company; returns whether a row was deleted. */
  removeTrackedCompany(careersUrl: string): boolean {
    const info = this.db
      .prepare("DELETE FROM tracked_companies WHERE careers_url = ?")
      .run(normalizeCareersUrl(careersUrl));
    return info.changes > 0;
  }

  /**
   * The most recent directory snapshot's companies (those seen in the latest scan that recorded the
   * directory). Used to surface companies that can't be auto-scanned for manual review.
   */
  listDirectoryCompanies(): CompanyRef[] {
    const rows = this.db
      .prepare(
        `SELECT careers_url, name FROM companies
         WHERE last_seen_scan = (SELECT MAX(last_seen_scan) FROM companies)
         ORDER BY name, careers_url`,
      )
      .all() as { careers_url: string; name: string | null }[];
    return rows.map((row) => ({
      careersUrl: row.careers_url,
      ...(row.name ? { name: row.name } : {}),
    }));
  }

  /** Open a new scan run of the given `kind` and return its sequential id (drives the diff +
   * posting expiry). A `"retry"` scan is a scoped rescan of failed companies. */
  startScan(kind: ScanScope = "full"): number {
    const info = this.db
      .prepare("INSERT INTO scans (started_at, kind) VALUES (datetime('now'), ?)")
      .run(kind);
    return Number(info.lastInsertRowid);
  }

  /**
   * Snapshot the directory for this scan and diff it against the previous snapshot: returns the
   * companies that appeared and disappeared. The first scan establishes a baseline (empty diff).
   */
  recordDirectory(
    scanId: number,
    companiesIn: CompanyRef[],
    options: { computeRemoved?: boolean } = {},
  ): { newCompanies: CompanyRef[]; removedCompanies: CompanyRef[] } {
    const computeRemoved = options.computeRemoved ?? true;
    // Normalized so case/trailing-slash/query-string variants of the same URL update one row
    // instead of the `PRIMARY KEY` admitting a near-duplicate (see `normalizeCareersUrl`).
    const companies = companiesIn.map((c) => ({
      ...c,
      careersUrl: normalizeCareersUrl(c.careersUrl),
    }));
    const existing = this.db
      .prepare("SELECT careers_url, name, last_seen_scan FROM companies")
      .all() as { careers_url: string; name: string | null; last_seen_scan: number }[];
    const existingUrls = new Set(existing.map((e) => e.careers_url));
    const currentUrls = new Set(companies.map((c) => c.careersUrl));
    // The previous scan run, from the scans table — so "removed" means dropped *this* scan only
    // (a company gone several scans ago has an older last_seen_scan and isn't re-reported).
    const prevRow = this.db.prepare("SELECT MAX(id) AS id FROM scans WHERE id < ?").get(scanId) as {
      id: number | null;
    };
    const prevScan = prevRow.id;
    const isBaseline = existing.length === 0;

    const newCompanies =
      !computeRemoved || isBaseline ? [] : companies.filter((c) => !existingUrls.has(c.careersUrl));
    const removedCompanies =
      !computeRemoved || isBaseline || prevScan === null
        ? []
        : existing
            .filter((e) => e.last_seen_scan === prevScan && !currentUrls.has(e.careers_url))
            .map((e) => ({ careersUrl: e.careers_url, ...(e.name ? { name: e.name } : {}) }));

    const upsert = this.db.prepare(
      `INSERT INTO companies (careers_url, id, name, first_seen_scan, last_seen_scan, last_seen_at)
       VALUES (@url, @id, @name, @scanId, @scanId, datetime('now'))
       ON CONFLICT(careers_url) DO UPDATE SET
         name = excluded.name,
         last_seen_scan = excluded.last_seen_scan,
         last_seen_at = excluded.last_seen_at`,
    );
    const upsertMany = this.db.transaction((rows: CompanyRef[]) => {
      for (const c of rows) {
        upsert.run({
          url: c.careersUrl,
          id: makeCompanyId(c.careersUrl),
          name: c.name ?? null,
          scanId,
        });
      }
    });
    upsertMany(companies);

    return { newCompanies, removedCompanies };
  }

  /**
   * Record this scan's per-company failures (final, post-retry warnings with a `careersUrl`).
   * A company already in `failed_leads` gets its `consecutive_failures` incremented and message
   * updated; a new failure is inserted at 1. Deletion is scoped to `attemptedUrls` — the set of
   * companies actually crawled this run: a row is cleared only when its company was attempted this
   * run AND is absent from `failures` (i.e. it recovered). Rows for companies NOT attempted this run
   * (e.g. everything outside a scoped `--retry-failed` rescan) are left untouched, so a scoped run
   * never wipes accumulated failure history for companies it didn't crawl.
   */
  recordScanFailures(
    scanId: number,
    failures: { careersUrl: string; company: string; message: string }[],
    attemptedUrls: Iterable<string>,
  ): void {
    const normalized = failures.map((f) => ({
      ...f,
      careersUrl: normalizeCareersUrl(f.careersUrl),
    }));
    const currentUrls = new Set(normalized.map((f) => f.careersUrl));
    const attemptedSet = new Set(Array.from(attemptedUrls, (url) => normalizeCareersUrl(url)));

    const existing = this.db.prepare("SELECT careers_url FROM failed_leads").all() as {
      careers_url: string;
    }[];
    const toDelete = existing.filter(
      (e) => attemptedSet.has(e.careers_url) && !currentUrls.has(e.careers_url),
    );

    const upsert = this.db.prepare(
      `INSERT INTO failed_leads
         (careers_url, company_id, company, message, consecutive_failures, last_failed_scan)
       VALUES (@careersUrl, @companyId, @company, @message, 1, @scanId)
       ON CONFLICT(careers_url) DO UPDATE SET
         company_id = excluded.company_id,
         company = excluded.company,
         message = excluded.message,
         consecutive_failures = failed_leads.consecutive_failures + 1,
         last_failed_scan = excluded.last_failed_scan`,
    );
    const del = this.db.prepare("DELETE FROM failed_leads WHERE careers_url = ?");

    const transaction = this.db.transaction(() => {
      for (const row of toDelete) del.run(row.careers_url);
      for (const f of normalized) {
        upsert.run({ ...f, companyId: makeCompanyId(f.careersUrl), scanId });
      }
    });
    transaction();
  }

  /** Companies with `consecutive_failures >= threshold`, for the "Needs attention" CLI/UI surfaces. */
  listNeedsAttention(
    threshold = 5,
  ): { careersUrl: string; company: string; message: string; consecutiveFailures: number }[] {
    const rows = this.db
      .prepare(
        `SELECT careers_url, company, message, consecutive_failures FROM failed_leads
         WHERE consecutive_failures >= ? ORDER BY consecutive_failures DESC, careers_url`,
      )
      .all(threshold) as {
      careers_url: string;
      company: string | null;
      message: string;
      consecutive_failures: number;
    }[];
    return rows.map((row) => ({
      careersUrl: row.careers_url,
      company: row.company ?? row.careers_url,
      message: row.message,
      consecutiveFailures: row.consecutive_failures,
    }));
  }

  /** Just the normalized URLs at/over `threshold` — for `discover()`'s retry pass to skip. */
  listRetrySkipUrls(threshold = 5): string[] {
    return this.listNeedsAttention(threshold).map((row) => row.careersUrl);
  }

  /**
   * Non-expired postings that were NOT seen in the given scan — candidates for a precise liveness
   * re-check (their company may have dropped from the directory, or the role may be gone from a
   * board that was scanned). Returns full `JobPosting`s so the re-check can re-fetch each source.
   */
  listLivePostingsNotSeen(scanId: number): JobPosting[] {
    const rows = this.db
      .prepare(
        `SELECT id, company, title, url, source, description, location, posted_at, fetched_at,
                company_id
         FROM postings
         WHERE expired_at IS NULL AND (last_seen_scan IS NULL OR last_seen_scan != ?)`,
      )
      .all(scanId) as {
      id: string;
      company: string;
      title: string;
      url: string;
      source: string;
      description: string;
      location: string | null;
      posted_at: string | null;
      fetched_at: string;
      company_id: string | null;
    }[];
    return rows.map((row) => ({
      id: row.id,
      company: row.company,
      title: row.title,
      url: row.url,
      source: row.source,
      description: row.description,
      ...(row.location ? { location: row.location } : {}),
      ...(row.posted_at ? { postedAt: new Date(row.posted_at) } : {}),
      fetchedAt: new Date(row.fetched_at),
      ...(row.company_id ? { companyId: row.company_id } : {}),
    }));
  }

  /** Mark a single posting expired (idempotent); returns whether it newly expired. */
  markPostingExpired(postingId: string): boolean {
    return (
      this.db
        .prepare(
          "UPDATE postings SET expired_at = datetime('now') WHERE id = ? AND expired_at IS NULL",
        )
        .run(postingId).changes > 0
    );
  }

  /**
   * Non-expired postings whose heuristic score meets `minHeuristic`, ranked score-desc then title,
   * each tagged with whether its match row was written by the LLM. Drives the `score` command's
   * candidate gating; expired postings are never re-scored.
   */
  listPostingsForScoring(opts: { minHeuristic: number }): ScoringCandidate[] {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.company, p.title, p.url, p.source, p.description, p.location,
                p.remote, p.country, p.posted_at, p.fetched_at,
                m.score, m.matched_skills, m.missing_skills, m.rationale, m.scorer
         FROM match_results m
         JOIN postings p ON p.id = m.posting_id
         WHERE p.expired_at IS NULL AND m.score >= ?
         ORDER BY m.score DESC, p.title`,
      )
      .all(opts.minHeuristic) as {
      id: string;
      company: string;
      title: string;
      url: string;
      source: string;
      description: string;
      location: string | null;
      remote: number | null;
      country: string | null;
      posted_at: string | null;
      fetched_at: string;
      score: number;
      matched_skills: string;
      missing_skills: string;
      rationale: string | null;
      scorer: string | null;
    }[];
    return rows.map((row) => ({
      posting: {
        id: row.id,
        company: row.company,
        title: row.title,
        url: row.url,
        source: row.source,
        description: row.description,
        ...(row.location ? { location: row.location } : {}),
        // Carry the structured remote flag so resolvePostingRemote in score-run honors it (the
        // flag wins over the location regex); omit when NULL so unknown stays undefined.
        ...(row.remote == null ? {} : { remote: row.remote === 1 }),
        ...(row.country ? { country: row.country } : {}),
        ...(row.posted_at ? { postedAt: new Date(row.posted_at) } : {}),
        fetchedAt: new Date(row.fetched_at),
      },
      current: {
        score: row.score,
        matchedSkills: JSON.parse(row.matched_skills) as string[],
        missingSkills: JSON.parse(row.missing_skills) as string[],
        ...(row.rationale ? { rationale: row.rationale } : {}),
      },
      heuristicScore: row.score,
      scorer: normalizeScorerTag(row.scorer),
      alreadyLlmScored: row.scorer === "llm",
    }));
  }

  /** Count of non-expired postings — the dry-run's "In DB" total before any filtering. */
  countLivePostings(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM postings WHERE expired_at IS NULL")
      .get() as { n: number };
    return row.n;
  }

  /** Record the outcome (counts + directory diff) of a finished scan. */
  finishScan(
    scanId: number,
    summary: {
      postingsSeen: number;
      companiesSeen: number;
      sourceCounts?: SourceCounts;
      newCompanies: CompanyRef[];
      removedCompanies: CompanyRef[];
    },
  ): void {
    this.db
      .prepare(
        `UPDATE scans SET finished_at = datetime('now'), postings_seen = @postings,
           companies_seen = @companies, new_companies = @new, removed_companies = @removed,
           source_counts = @sources
         WHERE id = @id`,
      )
      .run({
        id: scanId,
        postings: summary.postingsSeen,
        companies: summary.companiesSeen,
        new: JSON.stringify(summary.newCompanies),
        removed: JSON.stringify(summary.removedCompanies),
        sources: summary.sourceCounts ? JSON.stringify(summary.sourceCounts) : null,
      });
  }

  /** Per-source posting counts of the latest `limit` finished scans of this kind that recorded
   *  them, newest first. */
  recentSourceCounts(kind: ScanScope, limit: number): SourceCounts[] {
    const rows = this.db
      .prepare(
        `SELECT source_counts FROM scans
         WHERE kind = ? AND finished_at IS NOT NULL AND source_counts IS NOT NULL
         ORDER BY id DESC LIMIT ?`,
      )
      .all(kind, limit) as { source_counts: string }[];
    return rows
      .map((row) => parseSourceCounts(row.source_counts))
      .filter((counts): counts is SourceCounts => counts !== undefined);
  }

  /** Record why a scan stopped before finishing. */
  failScan(scanId: number, reason: string): void {
    this.db.prepare("UPDATE scans SET error = ? WHERE id = ?").run(reason, scanId);
  }

  /** The most recently completed scan (counts + directory diff), or undefined if none finished. */
  getLatestScan(): ScanRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM scans WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1")
      .get() as
      | {
          id: number;
          kind: string | null;
          started_at: string;
          finished_at: string;
          postings_seen: number | null;
          companies_seen: number | null;
          new_companies: string | null;
          removed_companies: string | null;
        }
      | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      kind: normalizeScanKind(row.kind),
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      postingsSeen: row.postings_seen,
      companiesSeen: row.companies_seen,
      newCompanies: row.new_companies ? (JSON.parse(row.new_companies) as CompanyRef[]) : [],
      removedCompanies: row.removed_companies
        ? (JSON.parse(row.removed_companies) as CompanyRef[])
        : [],
    };
  }

  getSetting(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  close(): void {
    this.db.close();
  }
}
