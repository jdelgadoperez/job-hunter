/**
 * Where an offset-paged board read stands after a page: keep going, finished, or finished short.
 *
 * `total` must be the count the FIRST page reported. Some boards (Workday's CXS API among them)
 * report the real total only on the first page and `0` after it, so trusting a later page's total
 * would end the read early and make it look complete.
 */
export type PageEnd = { kind: "more" } | { kind: "done" } | { kind: "partial"; reason: string };

export function pagedReadEnd(opts: {
  /** Jobs on the page just read. */
  pageLength: number;
  /** Jobs read so far, this page included (offset + pageLength). */
  fetched: number;
  /** The total the first page reported, if any. */
  total: number | undefined;
  /** Distinct jobs read so far. When the board's order shifts between pages, one job shows up
   *  twice and another never does, so page positions can reach the total with jobs missing. */
  distinct: number;
}): PageEnd {
  const { pageLength, fetched, total, distinct } = opts;
  const finished = (total !== undefined && total > 0 && fetched >= total) || pageLength === 0;
  if (!finished) return { kind: "more" };
  // The list ended. Fewer distinct jobs than the first page counted means some were missed.
  if (total !== undefined && distinct < total) {
    return { kind: "partial", reason: `listed ${distinct} of ${total}` };
  }
  return { kind: "done" };
}
