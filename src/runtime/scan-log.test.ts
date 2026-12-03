import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pruneScanLogs, resolveLogsDir, startScanLog } from "./scan-log";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "scan-log-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A clock that advances 1.5s per call, starting at a fixed instant. */
function steppingClock(start = Date.UTC(2026, 11, 2, 23, 0, 0)) {
  let t = start;
  return () => {
    const d = new Date(t);
    t += 1500;
    return d;
  };
}

describe("resolveLogsDir", () => {
  it("lives under the data dir", () => {
    expect(resolveLogsDir({ env: { JOB_HUNTER_HOME: "/data" } })).toBe(join("/data", "logs"));
  });
});

describe("startScanLog", () => {
  it("records progress, warnings with careers URLs, and the outcome", () => {
    const log = startScanLog({ scope: "full", dir, now: steppingClock() });
    log.progress({ kind: "leads", total: 2 });
    log.message("\u001b[33m  ! Failed to score posting p1: boom\u001b[39m");
    log.warnings([
      { source: "Genesys", message: "unexpected status 429", careersUrl: "https://g.example/jobs" },
      { source: "themuse", message: "unexpected status 403" },
    ]);
    log.finish({ count: 7, warnings: 2 });

    expect(log.path).toBe(join(dir, "scan-2026-12-02T23-00-00.000Z.log"));
    const text = readFileSync(log.path as string, "utf8");
    expect(text).toContain("scan started 2026-12-02T23:00:00.000Z (scope: full)");
    expect(text).toContain("+1.5s Found 2 companies to scan");
    // ANSI styling is stripped.
    expect(text).toContain("+3.0s   ! Failed to score posting p1: boom\n");
    expect(text).toContain("! [Genesys] unexpected status 429 — https://g.example/jobs");
    expect(text).toContain("! [themuse] unexpected status 403\n");
    expect(text).toContain("scan finished: 7 posting(s), 2 warning(s)");
    if (process.platform !== "win32") {
      expect(statSync(log.path as string).mode & 0o777).toBe(0o600);
    }
  });

  it("records a failed run", () => {
    const log = startScanLog({ scope: "retry", dir, now: steppingClock() });
    log.fail(new Error("No profile yet"));
    expect(readFileSync(log.path as string, "utf8")).toContain("scan failed: No profile yet");
  });

  it("keeps only the newest runs, counting the new one", () => {
    const start = Date.UTC(2026, 0, 1);
    for (let i = 0; i < 7; i += 1) {
      startScanLog({ scope: "full", dir, keep: 5, now: () => new Date(start + i * 60_000) });
    }
    const logs = readdirSync(dir).sort();
    expect(logs).toHaveLength(5);
    expect(logs[0]).toBe("scan-2026-01-01T00-02-00.000Z.log");
    expect(logs[4]).toBe("scan-2026-01-01T00-06-00.000Z.log");
  });

  it("degrades to a no-op when the log dir can't be created", () => {
    const blocker = join(dir, "file");
    writeFileSync(blocker, "");
    const log = startScanLog({ scope: "full", dir: join(blocker, "logs") });
    expect(log.path).toBeUndefined();
    expect(() => {
      log.progress({ kind: "directory" });
      log.finish({ count: 0, warnings: 0 });
    }).not.toThrow();
  });
});

describe("pruneScanLogs", () => {
  it("only touches scan logs", () => {
    writeFileSync(join(dir, "scan-a.log"), "");
    writeFileSync(join(dir, "scan-b.log"), "");
    writeFileSync(join(dir, "notes.txt"), "");
    pruneScanLogs(dir, 1);
    expect(readdirSync(dir).sort()).toEqual(["notes.txt", "scan-b.log"]);
  });
});
