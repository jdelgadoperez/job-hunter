import { DEFAULT_TRIAGE_LIMIT } from "@app/matching/score-defaults";
import { describe, expect, it } from "vitest";
import { DEFAULT_MIN_HEURISTIC, DEFAULT_SCORE_LIMIT, hasVerboseFlag, parseCli } from "./parse";

describe("parseCli", () => {
  it("parses scan", () => {
    expect(parseCli(["scan"])).toEqual({ kind: "scan", retryFailed: false, all: false });
  });

  it("parses scan with --retry-failed", () => {
    expect(parseCli(["scan", "--retry-failed"])).toEqual({
      kind: "scan",
      retryFailed: true,
      all: false,
    });
  });

  it("parses bare scan with retryFailed defaulting to false", () => {
    expect(parseCli(["scan"])).toEqual({ kind: "scan", retryFailed: false, all: false });
  });

  it("parses scan with --all", () => {
    expect(parseCli(["scan", "--all"])).toEqual({ kind: "scan", retryFailed: false, all: true });
  });

  it("parses scan with --freshness-hours", () => {
    expect(parseCli(["scan", "--freshness-hours", "6"])).toEqual({
      kind: "scan",
      retryFailed: false,
      all: false,
      freshnessHours: 6,
    });
    // 0 is valid (disables skipping).
    expect(parseCli(["scan", "--freshness-hours", "0"])).toEqual({
      kind: "scan",
      retryFailed: false,
      all: false,
      freshnessHours: 0,
    });
  });

  it("rejects an invalid --freshness-hours", () => {
    expect(parseCli(["scan", "--freshness-hours", "abc"])).toMatchObject({
      kind: "help",
      error: expect.stringContaining("freshness-hours"),
    });
    expect(parseCli(["scan", "--freshness-hours=-3"])).toMatchObject({
      kind: "help",
      error: expect.stringContaining("freshness-hours"),
    });
  });

  it("parses list with and without --min-score (defaulting to 50)", () => {
    expect(parseCli(["list"])).toEqual({
      kind: "list",
      minScore: 50,
      remoteOnly: false,
      includeApplied: false,
      onlyApplied: false,
      json: false,
    });
    expect(parseCli(["list", "--min-score", "70"])).toEqual({
      kind: "list",
      minScore: 70,
      remoteOnly: false,
      includeApplied: false,
      onlyApplied: false,
      json: false,
    });
    // An explicit 0 is honored (show everything).
    expect(parseCli(["list", "--min-score", "0"])).toEqual({
      kind: "list",
      minScore: 0,
      remoteOnly: false,
      includeApplied: false,
      onlyApplied: false,
      json: false,
    });
    // Non-numeric falls back to the default rather than NaN.
    expect(parseCli(["list", "--min-score", "abc"])).toEqual({
      kind: "list",
      minScore: 50,
      remoteOnly: false,
      includeApplied: false,
      onlyApplied: false,
      json: false,
    });
  });

  it("parses list --remote-only", () => {
    expect(parseCli(["list", "--remote-only"])).toEqual({
      kind: "list",
      minScore: 50,
      remoteOnly: true,
      includeApplied: false,
      onlyApplied: false,
      json: false,
    });
    expect(parseCli(["list", "--min-score", "60", "--remote-only"])).toEqual({
      kind: "list",
      minScore: 60,
      remoteOnly: true,
      includeApplied: false,
      onlyApplied: false,
      json: false,
    });
  });

  it("parses list --country", () => {
    expect(parseCli(["list", "--country", "US"])).toEqual({
      kind: "list",
      minScore: 50,
      remoteOnly: false,
      country: "US",
      includeApplied: false,
      onlyApplied: false,
      json: false,
    });
    expect(parseCli(["list", "--min-score", "60", "--country", "CA"])).toEqual({
      kind: "list",
      minScore: 60,
      remoteOnly: false,
      country: "CA",
      includeApplied: false,
      onlyApplied: false,
      json: false,
    });
    // Without --country the field is absent (undefined); remoteOnly defaults to false.
    expect(parseCli(["list"])).toEqual({
      kind: "list",
      minScore: 50,
      remoteOnly: false,
      includeApplied: false,
      onlyApplied: false,
      json: false,
    });
  });

  it("parses list --include-applied and --only-applied", () => {
    expect(parseCli(["list", "--include-applied"])).toEqual({
      kind: "list",
      minScore: 50,
      remoteOnly: false,
      includeApplied: true,
      onlyApplied: false,
      json: false,
    });
    expect(parseCli(["list", "--only-applied"])).toEqual({
      kind: "list",
      minScore: 50,
      remoteOnly: false,
      includeApplied: false,
      onlyApplied: true,
      json: false,
    });
  });

  it("parses serve with defaults, --port, --no-open, and --refresh-hours", () => {
    expect(parseCli(["serve"])).toEqual({ kind: "serve", open: true });
    expect(parseCli(["serve", "--port", "8080"])).toEqual({
      kind: "serve",
      port: 8080,
      open: true,
    });
    expect(parseCli(["serve", "--no-open"])).toEqual({ kind: "serve", open: false });
    expect(parseCli(["serve", "--refresh-hours", "12"])).toEqual({
      kind: "serve",
      open: true,
      refreshHours: 12,
    });
    // 0 is valid (disables the scheduler).
    expect(parseCli(["serve", "--refresh-hours", "0"])).toEqual({
      kind: "serve",
      open: true,
      refreshHours: 0,
    });
    // Out-of-range / non-numeric values are rejected.
    expect(parseCli(["serve", "--port", "abc"])).toMatchObject({
      kind: "help",
      error: expect.any(String),
    });
    expect(parseCli(["serve", "--port", "70000"])).toMatchObject({
      kind: "help",
      error: expect.any(String),
    });
    expect(parseCli(["serve", "--refresh-hours", "nope"])).toMatchObject({
      kind: "help",
      error: expect.any(String),
    });
  });

  it("parses profile with a path, else help", () => {
    expect(parseCli(["profile", "/tmp/cv.pdf"])).toEqual({
      kind: "profile",
      resumePath: "/tmp/cv.pdf",
    });
    expect(parseCli(["profile"])).toMatchObject({ kind: "help", error: expect.any(String) });
  });

  it("parses track subcommands", () => {
    expect(parseCli(["track", "add", "https://x.com/careers", "--name", "X Co"])).toEqual({
      kind: "track-add",
      url: "https://x.com/careers",
      name: "X Co",
    });
    expect(parseCli(["track", "add", "https://x.com/careers"])).toEqual({
      kind: "track-add",
      url: "https://x.com/careers",
    });
    expect(parseCli(["track", "list"])).toEqual({ kind: "track-list" });
    expect(parseCli(["track", "remove", "https://x.com/careers"])).toEqual({
      kind: "track-remove",
      url: "https://x.com/careers",
    });
    expect(parseCli(["track", "add"])).toMatchObject({ kind: "help", error: expect.any(String) });
    expect(parseCli(["track", "bogus"])).toMatchObject({ kind: "help", error: expect.any(String) });
  });

  it("returns help for no command or an unknown command", () => {
    expect(parseCli([])).toEqual({ kind: "help" });
    expect(parseCli(["frobnicate"])).toMatchObject({ kind: "help", error: expect.any(String) });
  });

  it("treats help/version flags as commands wherever they appear", () => {
    expect(parseCli(["--help"])).toEqual({ kind: "help" });
    expect(parseCli(["-h"])).toEqual({ kind: "help" });
    expect(parseCli(["help"])).toEqual({ kind: "help" });
    expect(parseCli(["--version"])).toEqual({ kind: "version" });
    expect(parseCli(["-v"])).toEqual({ kind: "version" });
    expect(parseCli(["version"])).toEqual({ kind: "version" });
  });

  it("scopes --help to a command topic (so `scan --help` documents scan)", () => {
    expect(parseCli(["scan", "--help"])).toEqual({ kind: "help", topic: "scan" });
    expect(parseCli(["track", "-h"])).toEqual({ kind: "help", topic: "track" });
    // `help <topic>` works too, and an unknown topic falls back to the global overview.
    expect(parseCli(["help", "list"])).toEqual({ kind: "help", topic: "list" });
    expect(parseCli(["help", "bogus"])).toEqual({ kind: "help" });
  });

  it("treats bare help/version as requests only in a command slot", () => {
    expect(parseCli(["track", "help"])).toEqual({ kind: "help", topic: "track" });
    expect(parseCli(["track", "add", "https://acme.example/help", "--name", "version"])).toEqual({
      kind: "track-add",
      url: "https://acme.example/help",
      name: "version",
    });
  });

  it("returns a help error instead of throwing on an unknown flag", () => {
    expect(() => parseCli(["scan", "--bogus-flag"])).not.toThrow();
    expect(parseCli(["scan", "--bogus-flag"])).toMatchObject({
      kind: "help",
      error: expect.stringContaining("--bogus-flag"),
    });
    // The raw Node parseArgs escape-hatch hint ("place it at the end after --") is noise for the
    // common typo case, so it should be trimmed off rather than surfaced verbatim.
    expect(parseCli(["scan", "--bogus-flag"])).not.toMatchObject({
      error: expect.stringContaining("place it at the end"),
    });
  });

  it("returns a help error instead of throwing on a dash-leading profile path", () => {
    expect(() => parseCli(["profile", "--resume-2026.pdf"])).not.toThrow();
    expect(parseCli(["profile", "--resume-2026.pdf"])).toMatchObject({
      kind: "help",
      error: expect.stringContaining("--resume-2026.pdf"),
    });
  });
});

describe("score command", () => {
  it("defaults min-heuristic and limit", () => {
    expect(parseCli(["score"])).toEqual({
      kind: "score",
      minHeuristic: DEFAULT_MIN_HEURISTIC,
      limit: DEFAULT_SCORE_LIMIT,
      triageLimit: DEFAULT_TRIAGE_LIMIT,
      rescore: false,
      dryRun: false,
      json: false,
    });
  });

  it("parses the knobs and flags", () => {
    expect(
      parseCli([
        "score",
        "--min-heuristic",
        "40",
        "--limit",
        "25",
        "--triage-limit",
        "300",
        "--rescore",
        "--dry-run",
        "--remote",
      ]),
    ).toEqual({
      kind: "score",
      minHeuristic: 40,
      limit: 25,
      triageLimit: 300,
      remoteOnly: true,
      rescore: true,
      dryRun: true,
      json: false,
    });
  });

  it("rejects an invalid --triage-limit", () => {
    expect(parseCli(["score", "--triage-limit", "0"])).toMatchObject({
      kind: "help",
      error: expect.stringContaining("--triage-limit"),
    });
  });

  it("parses --no-remote as an explicit override", () => {
    const cmd = parseCli(["score", "--no-remote"]);
    expect(cmd).toMatchObject({ kind: "score", remoteOnly: false });
  });
});

describe("config remote command", () => {
  it("parses on/off", () => {
    expect(parseCli(["config", "remote", "on"])).toEqual({
      kind: "config-remote",
      on: true,
    });
    expect(parseCli(["config", "remote", "off"])).toEqual({
      kind: "config-remote",
      on: false,
    });
  });

  it("errors on a bad value", () => {
    expect(parseCli(["config", "remote", "maybe"]).kind).toBe("help");
  });
});

describe("service command", () => {
  it("parses each lifecycle action", () => {
    for (const action of ["install", "uninstall", "start", "stop", "restart", "status"] as const) {
      expect(parseCli(["service", action])).toEqual({ kind: "service", action });
    }
  });

  it("returns a help error when no action is given", () => {
    const result = parseCli(["service"]);
    expect(result.kind).toBe("help");
    expect(result).toMatchObject({ error: expect.stringContaining("action") });
  });

  it("returns a help error for an unknown action", () => {
    const result = parseCli(["service", "reload"]);
    expect(result.kind).toBe("help");
    expect(result).toMatchObject({ error: expect.stringContaining("reload") });
  });
});

describe("short flag aliases", () => {
  it("accepts -p as an alias for --port on serve", () => {
    expect(parseCli(["serve", "-p", "3000"])).toMatchObject({ kind: "serve", port: 3000 });
  });

  it("accepts -a as an alias for --all on scan", () => {
    expect(parseCli(["scan", "-a"])).toMatchObject({ kind: "scan", all: true });
  });

  it("accepts -l as an alias for --limit on score", () => {
    expect(parseCli(["score", "-l", "5"])).toMatchObject({ kind: "score", limit: 5 });
  });

  it("accepts -n as an alias for --name on track add", () => {
    expect(parseCli(["track", "add", "https://x.com/careers", "-n", "Acme"])).toMatchObject({
      kind: "track-add",
      url: "https://x.com/careers",
      name: "Acme",
    });
  });
});

describe("--json flag", () => {
  it("sets json on list", () => {
    expect(parseCli(["list", "--json"])).toMatchObject({ kind: "list", json: true });
  });
  it("defaults json to false on list", () => {
    expect(parseCli(["list"])).toMatchObject({ kind: "list", json: false });
  });
  it("sets json on score", () => {
    expect(parseCli(["score", "--json"])).toMatchObject({ kind: "score", json: true });
  });
  it("defaults json to false on score", () => {
    expect(parseCli(["score"])).toMatchObject({ kind: "score", json: false });
  });
});

describe("hasVerboseFlag", () => {
  it("detects --verbose anywhere in argv", () => {
    expect(hasVerboseFlag(["scan", "--verbose"])).toBe(true);
    expect(hasVerboseFlag(["--verbose", "list"])).toBe(true);
  });
  it("is false when absent", () => {
    expect(hasVerboseFlag(["scan"])).toBe(false);
  });
});

describe("parseCli boards", () => {
  it("parses the keyword and remote overrides", () => {
    expect(parseCli(["boards"])).toEqual({ kind: "boards" });
    expect(parseCli(["boards", "-k", "vet tech", "--remote"])).toEqual({
      kind: "boards",
      keyword: "vet tech",
      remote: true,
    });
    expect(parseCli(["boards", "--no-remote"])).toEqual({ kind: "boards", remote: false });
    expect(parseCli(["boards", "extra"])).toMatchObject({ kind: "help" });
    expect(parseCli(["boards", "--remote", "--no-remote"])).toMatchObject({ kind: "help" });
  });

  it("parses add, edit and remove for the user's own boards", () => {
    const url = "https://x.test/search";
    expect(parseCli(["boards", "add", url, "-n", "X", "--keyword-param", "q"])).toEqual({
      kind: "boards-add",
      board: { name: "X", url, keyword: "q" },
    });
    expect(
      parseCli(["boards", "edit", "X", "--remote-param", "remote=1", "--location-param", ""]),
    ).toEqual({ kind: "boards-edit", board: "X", patch: { remote: "remote=1", location: "" } });
    expect(parseCli(["boards", "edit", "X", "--name", "Y", "--url", url])).toEqual({
      kind: "boards-edit",
      board: "X",
      patch: { name: "Y", url },
    });
    expect(parseCli(["boards", "remove", "X"])).toEqual({ kind: "boards-remove", board: "X" });
  });

  it("explains an incomplete add, edit or remove", () => {
    for (const args of [
      ["add", "https://x.test/search"],
      ["add", "--name", "X"],
      ["add", "https://x.test", "extra", "--name", "X"],
      ["add", "https://x.test", "--name", "X", "--bogus"],
      ["edit", "X"],
      ["edit", "--name", "Y"],
      ["remove"],
      ["remove", "Two", "Words"],
      ["remove", "X", "--bogus"],
    ]) {
      expect(parseCli(["boards", ...args]), args.join(" ")).toMatchObject({
        kind: "help",
        error: expect.any(String),
      });
    }
  });
});

describe("parseCli feeds", () => {
  it("parses add (with a name), list and remove", () => {
    expect(parseCli(["feeds", "add", "https://x.test/rss", "--name", "X"])).toEqual({
      kind: "feeds-add",
      url: "https://x.test/rss",
      name: "X",
    });
    expect(parseCli(["feeds", "list"])).toEqual({ kind: "feeds-list" });
    expect(parseCli(["feeds", "remove", "https://x.test/rss"])).toEqual({
      kind: "feeds-remove",
      url: "https://x.test/rss",
    });
  });

  it("asks for a URL or a known subcommand", () => {
    expect(parseCli(["feeds", "add"])).toMatchObject({ kind: "help", error: expect.any(String) });
    expect(parseCli(["feeds", "remove"])).toMatchObject({ kind: "help" });
    expect(parseCli(["feeds", "nope"])).toMatchObject({ kind: "help" });
    expect(parseCli(["feeds", "add", "https://x.test", "--bogus"])).toMatchObject({ kind: "help" });
  });
});
