import { describe, expect, it } from "vitest";
import { toDate } from "./dates";

describe("toDate", () => {
  it("reads ISO strings and epoch milliseconds", () => {
    expect(toDate("2026-11-02T10:00:00-05:00")?.toISOString()).toBe("2026-11-02T15:00:00.000Z");
    expect(toDate(Date.UTC(2026, 10, 3))?.toISOString()).toBe("2026-11-03T00:00:00.000Z");
  });

  it("returns undefined for missing or unreadable values", () => {
    expect(toDate(undefined)).toBeUndefined();
    expect(toDate(null)).toBeUndefined();
    expect(toDate("")).toBeUndefined();
    expect(toDate("not a date")).toBeUndefined();
  });
});
