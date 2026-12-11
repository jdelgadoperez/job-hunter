import { describe, expect, it } from "vitest";
import { pagedReadEnd } from "./paging";

const end = (pageLength: number, total: number | undefined, distinct: number, added = pageLength) =>
  pagedReadEnd({ pageLength, pageSize: 20, total, distinct, added });

describe("pagedReadEnd", () => {
  it("keeps going after a full page, even one that reaches the total", () => {
    // A job posted mid-read can push an open job onto the next page.
    expect(end(20, 40, 40)).toEqual({ kind: "more" });
    expect(end(20, undefined, 20)).toEqual({ kind: "more" });
  });

  it("keeps going after a short page before the total (the board may serve smaller pages)", () => {
    expect(end(10, 45, 10)).toEqual({ kind: "more" });
  });

  it("finishes on a short or empty page that accounts for the total", () => {
    expect(end(5, 45, 45)).toEqual({ kind: "done" });
    expect(end(0, 40, 40)).toEqual({ kind: "done" });
    expect(end(0, 0, 0)).toEqual({ kind: "done" });
    expect(end(0, undefined, 40)).toEqual({ kind: "done" });
  });

  it("doesn't stop on a 0 total, as Workday reports on later pages", () => {
    expect(end(3, 0, 23)).toEqual({ kind: "more" });
    expect(end(0, 0, 23)).toEqual({ kind: "done" });
  });

  it("reports a list that ends short of the first page's total as cut short", () => {
    expect(end(0, 60, 40)).toEqual({ kind: "partial", reason: "listed 40 of 60" });
    // Page positions reached 40, but one job showed up twice, so another never did.
    expect(end(0, 40, 39)).toEqual({ kind: "partial", reason: "listed 39 of 40" });
  });

  it("stops on a full page that adds no new jobs (a board that ignores the offset)", () => {
    expect(end(20, 40, 40, 0)).toEqual({ kind: "done" });
    expect(end(20, 60, 40, 0)).toEqual({ kind: "partial", reason: "listed 40 of 60" });
    expect(end(20, undefined, 40, 0)).toEqual({
      kind: "partial",
      reason: "a page repeated jobs already read",
    });
  });
});
