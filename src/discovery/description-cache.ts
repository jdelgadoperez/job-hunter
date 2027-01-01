/**
 * A cache of job descriptions fetched from per-job detail endpoints, keyed by the job's URL. ATS
 * boards whose list endpoint omits the description (Workday) otherwise cost one request per job on
 * every scan; Workday throttles that load, and its integration guidance recommends caching. A cached
 * description is reused only while the job's list-visible fields (its fingerprint) are unchanged and
 * it isn't older than the max age, so edits still flow in.
 *
 * Both stores implement it (local SQLite `Repository`, hosted `PostgresScanStore`); methods may be
 * sync or async, like `ScanStore`. Callers must treat any error as a cache miss.
 */
export type CachedDescription = { fingerprint: string; description: string; fetchedAt: Date };

export type CachedDescriptionEntry = CachedDescription & { url: string };

export interface DescriptionCache {
  getDescriptions(
    urls: readonly string[],
  ): Map<string, CachedDescription> | Promise<Map<string, CachedDescription>>;
  /** Upsert entries, and drop entries not refreshed in `DESCRIPTION_CACHE_PRUNE_DAYS`. */
  putDescriptions(entries: readonly CachedDescriptionEntry[]): void | Promise<void>;
}

/** Refetch a cached description once it's older than this, even if nothing visible changed. */
export const DESCRIPTION_MAX_AGE_DAYS = 7;
/**
 * Runs per day the refresh cap is sized for: the hosted worker scans twice a day. A board's backlog
 * of due entries then clears over about a week; a once-a-day local scan takes about two.
 */
export const DESCRIPTION_REFRESH_RUNS_PER_DAY = 2;
/** Entries untouched this long belong to jobs that are long gone; stores prune them on write. */
export const DESCRIPTION_CACHE_PRUNE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Joins the parts of a fingerprint. Not NUL: SQLite stores it, but a Postgres text column rejects it,
 * and callers swallow cache errors, so the hosted cache would silently never save.
 */
export const FINGERPRINT_SEPARATOR = "\u001f";

/** The list-visible fields of a job; a change to any of them forces a fresh description. */
export function descriptionFingerprint(job: { title: string; location?: string }): string {
  return `${job.title}${FINGERPRINT_SEPARATOR}${job.location ?? ""}`;
}

export type DetailPlan<T> = {
  /** Jobs whose description must be fetched (new, changed, or picked for a stale refresh). */
  fetch: T[];
  /** Jobs served from the cache, with their cached description. */
  reuse: { job: T; description: string }[];
};

/**
 * Decide which of a board's jobs need a detail fetch. New or changed jobs (no entry, or a different
 * fingerprint) are always fetched. Jobs whose entry is older than `maxAgeDays` are refreshed oldest
 * first, but at most `max(10, ceil(jobs / (maxAgeDays * DESCRIPTION_REFRESH_RUNS_PER_DAY)))` per board
 * per run, so a large board's refreshes spread across the week instead of all landing on the same
 * day; the rest reuse the cache.
 */
export function planDetailFetches<T extends { url: string; fingerprint: string }>(
  jobs: readonly T[],
  cached: ReadonlyMap<string, CachedDescription>,
  now: Date,
  maxAgeDays = DESCRIPTION_MAX_AGE_DAYS,
): DetailPlan<T> {
  const fetch: T[] = [];
  const reuse: DetailPlan<T>["reuse"] = [];
  const stale: { job: T; entry: CachedDescription }[] = [];
  const cutoff = now.getTime() - maxAgeDays * DAY_MS;

  for (const job of jobs) {
    const entry = cached.get(job.url);
    if (!entry || entry.fingerprint !== job.fingerprint) {
      fetch.push(job);
    } else if (entry.fetchedAt.getTime() < cutoff) {
      stale.push({ job, entry });
    } else {
      reuse.push({ job, description: entry.description });
    }
  }

  const refreshCap = Math.max(
    10,
    Math.ceil(jobs.length / (maxAgeDays * DESCRIPTION_REFRESH_RUNS_PER_DAY)),
  );
  stale.sort((a, b) => a.entry.fetchedAt.getTime() - b.entry.fetchedAt.getTime());
  stale.forEach(({ job, entry }, i) => {
    if (i < refreshCap) fetch.push(job);
    else reuse.push({ job, description: entry.description });
  });

  return { fetch, reuse };
}

/** In-memory `DescriptionCache` for tests. */
export class MemoryDescriptionCache implements DescriptionCache {
  readonly entries = new Map<string, CachedDescription>();

  getDescriptions(urls: readonly string[]): Map<string, CachedDescription> {
    const found = new Map<string, CachedDescription>();
    for (const url of urls) {
      const entry = this.entries.get(url);
      if (entry) found.set(url, entry);
    }
    return found;
  }

  putDescriptions(entries: readonly CachedDescriptionEntry[]): void {
    for (const { url, ...entry } of entries) this.entries.set(url, entry);
  }
}
