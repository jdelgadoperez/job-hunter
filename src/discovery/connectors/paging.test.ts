import { describe, expect, it } from "vitest";
import { pagedReadEnd } from "./paging";

describe("pagedReadEnd", () => {
  it("finishes once the first page's total is reached", () => {
    expect(pagedReadEnd({ pageLength: 20, fetched: 40, total: 40 })).toEqual({ kind: "done" });
  });

  it("keeps going while pages have jobs and the total isn't reached", () => {
    expect(pagedReadEnd({ pageLength: 20, fetched: 20, total: 45 })).toEqual({ kind: "more" });
  });

  it("keeps going on a non-empty page when no total (or a 0 total) was reported", () => {
    expect(pagedReadEnd({ pageLength: 20, fetched: 20, total: undefined })).toEqual({
      kind: "more",
    });
    expect(pagedReadEnd({ pageLength: 20, fetched: 20, total: 0 })).toEqual({ kind: "more" });
  });

  it("finishes on an empty page", () => {
    expect(pagedReadEnd({ pageLength: 0, fetched: 40, total: undefined })).toEqual({
      kind: "done",
    });
    expect(pagedReadEnd({ pageLength: 0, fetched: 0, total: 0 })).toEqual({ kind: "done" });
  });

  it("reports an empty page short of the total as a cut-short read", () => {
    expect(pagedReadEnd({ pageLength: 0, fetched: 40, total: 60 })).toEqual({
      kind: "partial",
      reason: "listed 40 of 60",
    });
  });
});
