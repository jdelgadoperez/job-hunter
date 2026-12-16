import type { JobPosting, Warning } from "@app/domain/types";

/** Postings found per source (`greenhouse`, `workday`, `browser`, a feed's own source, …). */
export type SourceCounts = Record<string, number>;

/** A source needs at least this many postings last time before a drop is worth a warning. */
export const MIN_BASELINE = 10;
/** A source that finds less than this share of its baseline is reported. */
export const DROP_RATIO = 0.5;
/**
 * How many recent full scans the baseline spans. Each source's baseline is its best count among
 * them, so a source that stays broken keeps being reported for this many scans instead of only
 * once, and a legitimate drop stops being reported after that.
 */
export const BASELINE_SCANS = 3;

/** How many postings each source yielded in one scan. */
export function countBySource(postings: readonly Pick<JobPosting, "source">[]): SourceCounts {
  const counts: SourceCounts = {};
  for (const { source } of postings) counts[source] = (counts[source] ?? 0) + 1;
  return counts;
}

/** Each source's best count across recent scans (newest first or not), or undefined for none. */
export function baselineCounts(recent: readonly SourceCounts[]): SourceCounts | undefined {
  if (recent.length === 0) return undefined;
  const best: SourceCounts = {};
  for (const counts of recent) {
    for (const [source, count] of Object.entries(counts)) {
      best[source] = Math.max(best[source] ?? 0, count);
    }
  }
  return best;
}

/**
 * Sources that found far fewer postings than their baseline (see `baselineCounts`): none at all,
 * or under half. A source that quietly breaks (a changed API, a block, a parser that stopped
 * matching) otherwise only shows as a smaller total. Sources too small to judge are skipped.
 */
export function yieldDrops(current: SourceCounts, previous: SourceCounts | undefined): Warning[] {
  if (!previous) return [];
  const drops: Warning[] = [];
  for (const [source, before] of Object.entries(previous).sort(([a], [b]) => a.localeCompare(b))) {
    if (before < MIN_BASELINE) continue;
    const now = current[source] ?? 0;
    if (now === 0) {
      drops.push({
        source,
        message: `found no postings this scan, down from ${before} in recent scans`,
      });
    } else if (now < before * DROP_RATIO) {
      drops.push({
        source,
        message: `found ${now} postings this scan, down from ${before} in recent scans`,
      });
    }
  }
  return drops;
}

/** Stored source counts (a JSON string, or an object from a jsonb column), or undefined if they
 *  aren't a plain map of numbers. */
export function parseSourceCounts(stored: unknown): SourceCounts | undefined {
  let value = stored;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const counts: SourceCounts = {};
  for (const [source, count] of Object.entries(value)) {
    if (typeof count !== "number" || !Number.isFinite(count)) return undefined;
    counts[source] = count;
  }
  return counts;
}
