import { describe, expect, it } from "vitest";
import { baselineCounts, countBySource, parseSourceCounts, yieldDrops } from "./source-yield";

describe("countBySource", () => {
  it("counts postings per source", () => {
    expect(
      countBySource([{ source: "greenhouse" }, { source: "lever" }, { source: "greenhouse" }]),
    ).toEqual({ greenhouse: 2, lever: 1 });
  });
});

describe("yieldDrops", () => {
  it("says nothing without an earlier scan to compare with", () => {
    expect(yieldDrops({ greenhouse: 0 }, undefined)).toEqual([]);
  });

  it("reports a source that found nothing or under half of last time", () => {
    expect(
      yieldDrops({ lever: 40, workday: 10 }, { greenhouse: 200, lever: 50, workday: 30 }),
    ).toEqual([
      {
        source: "greenhouse",
        message: "found no postings this scan, down from 200 in recent scans",
      },
      { source: "workday", message: "found 10 postings this scan, down from 30 in recent scans" },
    ]);
  });

  it("leaves alone a source at half or more, a small source, and a new one", () => {
    expect(yieldDrops({ lever: 25, rippling: 0, ashby: 5 }, { lever: 50, rippling: 9 })).toEqual(
      [],
    );
  });
});

describe("parseSourceCounts", () => {
  it("reads a JSON string or a jsonb object", () => {
    expect(parseSourceCounts('{"lever":3}')).toEqual({ lever: 3 });
    expect(parseSourceCounts({ lever: 3 })).toEqual({ lever: 3 });
  });

  it("refuses anything that isn't a map of numbers", () => {
    for (const bad of ["not json", "[1]", '{"lever":"3"}', null, 7]) {
      expect(parseSourceCounts(bad)).toBeUndefined();
    }
  });
});

describe("baselineCounts", () => {
  it("takes each source's best count across recent scans", () => {
    expect(
      baselineCounts([{ lever: 0, ashby: 12 }, { lever: 40 }, { lever: 35, ashby: 3 }]),
    ).toEqual({ lever: 40, ashby: 12 });
  });

  it("has no baseline without scans", () => {
    expect(baselineCounts([])).toBeUndefined();
  });
});
