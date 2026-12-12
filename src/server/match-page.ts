import type { JobPosting } from "@app/domain/types";

/** Most cards one `/api/matches` request returns; the dashboard asks for 50 at a time. */
export const MAX_MATCH_PAGE = 500;
export const DEFAULT_MATCH_PAGE = 50;

/** One page of matches, plus what the dashboard needs about the whole filtered set. */
export type MatchPage<T> = {
  /** The page's matches, without descriptions: the list never shows them, and they're most of
   *  the payload. */
  items: (Omit<T, "posting"> & { posting: Omit<JobPosting, "description"> })[];
  /** How many matches the filters select in all. */
  total: number;
  /** Countries across the whole filtered set, for the country picker. */
  countries: string[];
  /** With a country filter, how many of `total` have a location that couldn't be placed (they're
   *  kept rather than silently dropped). */
  unknownLocation: number;
};

/**
 * Cut an already filtered and ordered match list down to `[offset, offset + limit)`. Paging after
 * filtering is what lets the license filter (which reads descriptions) and the remote filter (which
 * runs in JS) stay exact; only the page goes over the wire.
 */
export function pageMatches<T extends { posting: JobPosting }>(
  matches: T[],
  opts: { offset: number; limit: number; country?: string },
): MatchPage<T> {
  const countries = new Set<string>();
  let unknownLocation = 0;
  for (const match of matches) {
    if (match.posting.country) countries.add(match.posting.country);
    else if (opts.country !== undefined) unknownLocation += 1;
  }
  const items = matches.slice(opts.offset, opts.offset + opts.limit).map((match) => {
    const { description: _description, ...posting } = match.posting;
    return { ...match, posting };
  });
  return { items, total: matches.length, countries: [...countries].sort(), unknownLocation };
}

/** A non-negative whole number from a query parameter, else `fallback`; capped at `max`. */
export function queryInt(raw: string | undefined, fallback: number, max: number): number {
  const parsed = raw === undefined ? Number.NaN : Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, max);
}
