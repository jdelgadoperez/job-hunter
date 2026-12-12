import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_MATCH_VIEW,
  initialMatchView,
  saveMatchView,
  viewFromQuery,
  viewToQuery,
} from "./match-view";

afterEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("match view query", () => {
  it("writes nothing for the defaults", () => {
    expect(viewToQuery(DEFAULT_MATCH_VIEW)).toBe("");
  });

  it("round-trips every filter", () => {
    const view = {
      minScore: 70,
      search: "platform engineer",
      sort: "posted" as const,
      remoteOnly: true,
      country: "Germany",
      includeExpired: true,
      includeDismissed: true,
      includeApplied: true,
      onlyApplied: true,
      hideUnlicensed: true,
    };
    expect(viewFromQuery(viewToQuery(view))).toEqual(view);
  });

  it("falls back to the default for malformed values", () => {
    expect(viewFromQuery("min=abc&sort=random&q=%20%20&remote=yes")).toEqual(DEFAULT_MATCH_VIEW);
    expect(viewFromQuery("min=150").minScore).toBe(DEFAULT_MATCH_VIEW.minScore);
    expect(viewFromQuery("min=-5").minScore).toBe(DEFAULT_MATCH_VIEW.minScore);
  });
});

describe("initialMatchView", () => {
  it("prefers the URL over the stored view", () => {
    window.localStorage.setItem("job-hunter:matches-view", "min=30");
    window.history.replaceState(null, "", "/#matches?min=80");
    expect(initialMatchView().minScore).toBe(80);
  });

  it("uses the stored view when the URL has none", () => {
    window.localStorage.setItem("job-hunter:matches-view", "sort=company");
    window.history.replaceState(null, "", "/#matches");
    expect(initialMatchView().sort).toBe("company");
  });

  it("ignores a query on another tab's hash", () => {
    window.history.replaceState(null, "", "/#companies?min=80");
    expect(initialMatchView()).toEqual(DEFAULT_MATCH_VIEW);
  });

  it("starts from the defaults with neither", () => {
    expect(initialMatchView()).toEqual(DEFAULT_MATCH_VIEW);
  });
});

describe("saveMatchView", () => {
  it("puts the view in the URL and storage while on the matches tab", () => {
    window.history.replaceState(null, "", "/#matches");
    const before = window.history.length;
    saveMatchView({ ...DEFAULT_MATCH_VIEW, remoteOnly: true });
    expect(window.location.hash).toBe("#matches?remote=1");
    expect(window.history.length).toBe(before);
    expect(window.localStorage.getItem("job-hunter:matches-view")).toBe("remote=1");
  });

  it("drops the query once the view is back to the defaults", () => {
    window.history.replaceState(null, "", "/#matches?remote=1");
    saveMatchView(DEFAULT_MATCH_VIEW);
    expect(window.location.hash).toBe("#matches");
  });

  it("leaves another tab's URL alone", () => {
    window.history.replaceState(null, "", "/#companies");
    saveMatchView({ ...DEFAULT_MATCH_VIEW, remoteOnly: true });
    expect(window.location.hash).toBe("#companies");
    expect(window.localStorage.getItem("job-hunter:matches-view")).toBe("remote=1");
  });
});
