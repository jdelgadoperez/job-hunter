import type { JobPosting, Warning } from "@app/domain/types";

/** Postings found per source (`greenhouse`, `workday`, `browser`, a feed's own source, …). */
export type SourceCounts = Record<string, number>;

/** A source needs at least this many postings last time before a drop is worth a warning. */
export const MIN_BASELINE = 10;
/** A source that finds less than this share of what it found last time is reported. */
export const DROP_RATIO = 0.5;

/** How many postings each source yielded in one scan. */
export function countBySource(postings: readonly Pick<JobPosting, "source">[]): SourceCounts {
  const counts: SourceCounts = {};
  for (const { source } of postings) counts[source] = (counts[source] ?? 0) + 1;
  return counts;
}

/**
 * Sources that found far fewer postings than in the previous scan of the same kind: none at all, or
 * under half. A source that quietly breaks (a changed API, a block, a parser that stopped matching)
 * otherwise only shows as a smaller total. Sources too small last time to judge are skipped.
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
        message: `found no postings this scan, down from ${before} last scan`,
      });
    } else if (now < before * DROP_RATIO) {
      drops.push({
        source,
        message: `found ${now} postings this scan, down from ${before} last scan`,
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
