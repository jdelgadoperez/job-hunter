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
}): PageEnd {
  const { pageLength, fetched, total } = opts;
  if (total !== undefined && total > 0 && fetched >= total) return { kind: "done" };
  if (pageLength > 0) return { kind: "more" };
  // An empty page ends the list. Short of the reported total, it ended early.
  if (total !== undefined && fetched < total) {
    return { kind: "partial", reason: `listed ${fetched} of ${total}` };
  }
  return { kind: "done" };
}
