/**
 * Where an offset-paged board read stands after a page: keep going, finished, or finished short.
 *
 * The read ends on an empty page, or on a short page once the reported total is reached. A FULL page
 * that reaches the total isn't the end: a job posted mid-read pushes the others along and can leave
 * an open job on the next page. (A short page before the total doesn't end it either, in case the
 * board serves smaller pages than asked for.) The total must be the count the FIRST page reported:
 * some boards (Workday's CXS API among them) say `0` on later pages.
 */
export type PageEnd = { kind: "more" } | { kind: "done" } | { kind: "partial"; reason: string };

export function pagedReadEnd(opts: {
  /** Jobs on the page just read. */
  pageLength: number;
  /** How many jobs a page holds when the board has more. */
  pageSize: number;
  /** The total the first page reported, if any. */
  total: number | undefined;
  /** Distinct jobs read so far. When the board's order shifts between pages, one job shows up
   *  twice and another never does, so a read can reach the total with jobs missing. */
  distinct: number;
  /** Distinct jobs this page added. A full page of jobs already read means the board ignores the
   *  offset (or clamps it), so reading on would only repeat it. */
  added: number;
}): PageEnd {
  const { pageLength, pageSize, total, distinct, added } = opts;
  const reachedTotal = total !== undefined && total > 0 && distinct >= total;
  const stalled = pageLength > 0 && added === 0;
  const finished = pageLength === 0 || stalled || (reachedTotal && pageLength < pageSize);
  if (!finished) return { kind: "more" };
  // The list ended. Fewer distinct jobs than the first page counted means some were
  // missed (the order shifted, or a job closed mid-read and the rest moved up a page).
  if (total !== undefined && distinct < total) {
    return { kind: "partial", reason: `listed ${distinct} of ${total}` };
  }
  // Repeats with no total to check against: can't tell whether anything was missed.
  if (stalled && total === undefined) {
    return { kind: "partial", reason: "a page repeated jobs already read" };
  }
  return { kind: "done" };
}
