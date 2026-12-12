import { makePostingId } from "@app/discovery/posting-id";
import { describe, expect, it } from "vitest";
import { planRekey, type RekeyRow } from "./rekey-plan";

const row = (over: Partial<RekeyRow> & { id: string }): RekeyRow => ({
  url: "https://boards.greenhouse.io/acme/jobs/1",
  title: "Engineer",
  source: "greenhouse",
  expiredAt: null,
  fetchedAt: "2026-12-01T00:00:00.000Z",
  ...over,
});
const current = makePostingId({
  source: "greenhouse",
  title: "Engineer",
  url: "https://boards.greenhouse.io/acme/jobs/1",
});

describe("planRekey", () => {
  it("renames a lone row onto its current id", () => {
    expect(planRekey([row({ id: "old" })])).toEqual({
      renames: [{ from: "old", to: current }],
      duplicates: [],
    });
  });

  it("is a no-op once rows are on their current ids", () => {
    expect(planRekey([row({ id: current })])).toEqual({ renames: [], duplicates: [] });
  });

  it("keeps the live row of a renamed job and marks the other copy a duplicate", () => {
    const plan = planRekey([
      row({ id: "renamed", title: "Senior Engineer", fetchedAt: "2026-12-10T00:00:00.000Z" }),
      row({ id: "before", expiredAt: "2026-12-10T00:00:00.000Z" }),
    ]);
    expect(plan).toEqual({
      renames: [{ from: "renamed", to: current }],
      duplicates: [{ id: "before", keptId: current }],
    });
  });

  it("prefers a row already on the current id, then the most recently fetched", () => {
    expect(
      planRekey([
        row({ id: "older" }),
        row({ id: current, expiredAt: "2026-12-02T00:00:00.000Z" }),
      ]),
    ).toEqual({ renames: [], duplicates: [{ id: "older", keptId: current }] });
    expect(
      planRekey([
        row({ id: "a", url: "https://boards.greenhouse.io/acme/jobs/1?gh_src=x" }),
        row({ id: "b", fetchedAt: "2026-12-05T00:00:00.000Z" }),
      ]),
    ).toEqual({
      renames: [{ from: "b", to: current }],
      duplicates: [{ id: "a", keptId: current }],
    });
  });
});
