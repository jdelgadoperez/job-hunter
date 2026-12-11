import { describe, expect, it } from "vitest";
import { pagedReadEnd } from "./paging";

describe("pagedReadEnd", () => {
  it("finishes once the first page's total is reached", () => {
    expect(pagedReadEnd({ pageLength: 20, fetched: 40, total: 40, distinct: 40 })).toEqual({
      kind: "done",
    });
  });

  it("keeps going while pages have jobs and the total isn't reached", () => {
    expect(pagedReadEnd({ pageLength: 20, fetched: 20, total: 45, distinct: 20 })).toEqual({
      kind: "more",
    });
  });

  it("keeps going on a non-empty page when no total (or a 0 total) was reported", () => {
    expect(pagedReadEnd({ pageLength: 20, fetched: 20, total: undefined, distinct: 20 })).toEqual({
      kind: "more",
    });
    expect(pagedReadEnd({ pageLength: 20, fetched: 20, total: 0, distinct: 20 })).toEqual({
      kind: "more",
    });
  });

  it("finishes on an empty page", () => {
    expect(pagedReadEnd({ pageLength: 0, fetched: 40, total: undefined, distinct: 40 })).toEqual({
      kind: "done",
    });
    expect(pagedReadEnd({ pageLength: 0, fetched: 0, total: 0, distinct: 0 })).toEqual({
      kind: "done",
    });
  });

  it("reports an empty page short of the total as a cut-short read", () => {
    expect(pagedReadEnd({ pageLength: 0, fetched: 40, total: 60, distinct: 40 })).toEqual({
      kind: "partial",
      reason: "listed 40 of 60",
    });
  });

  it("reports a read that reached the total with a repeated job as cut short", () => {
    // Page positions reached 40, but one job showed up twice, so another never did.
    expect(pagedReadEnd({ pageLength: 20, fetched: 40, total: 40, distinct: 39 })).toEqual({
      kind: "partial",
      reason: "listed 39 of 40",
    });
  });
});
