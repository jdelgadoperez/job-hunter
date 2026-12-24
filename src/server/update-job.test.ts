import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyUpdateFailure,
  manualUpdateCommand,
  type RestartMode,
  resolveRestartMode,
  stepFromLine,
  UpdateJobManager,
  type UpdateRunner,
} from "./update-job";

function manager(
  restartMode: RestartMode = "manual",
  extra: { onUpdated?: () => void; restartDelayMs?: number } = {},
) {
  const restart = vi.fn();
  const jobs = new UpdateJobManager({
    restartMode,
    manualCommand: "./update.sh",
    restart,
    restartDelayMs: 0,
    ...extra,
  });
  return { jobs, restart };
}

/** A runner that prints `lines` and exits with `exitCode`. */
function scripted(lines: string[], exitCode: number | null): UpdateRunner {
  return async (onLine) => {
    for (const line of lines) onLine(line);
    return { exitCode };
  };
}

async function settle(jobs: UpdateJobManager) {
  for (let i = 0; i < 20 && jobs.getStatus().state === "running"; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
  return jobs.getStatus();
}

const SUCCESS_LINES = [
  "Pulling the latest version…",
  "Updating 1234..5678",
  "Refreshing dependencies…",
  "added 3 packages",
  "Re-running setup…",
  "✓ Update complete.",
];

afterEach(() => vi.useRealTimers());

describe("stepFromLine", () => {
  it.each([
    ["Pulling the latest version…", "pull"],
    ["Pulling the latest version...", "pull"],
    ["Refreshing dependencies…", "install"],
    ["  Re-running setup...", "setup"],
    ["added 3 packages", null],
  ])("%s → %s", (line, step) => {
    expect(stepFromLine(line)).toBe(step);
  });
});

describe("classifyUpdateFailure", () => {
  it("explains local changes blocking git pull", () => {
    const message = classifyUpdateFailure("pull", [
      "error: Your local changes to the following files would be overwritten by merge:",
    ]);
    expect(message).toContain("Changes in your job-hunter folder");
  });

  it("explains a diverged branch the same way", () => {
    expect(
      classifyUpdateFailure("pull", ["fatal: Not possible to fast-forward, aborting."]),
    ).toContain("git status");
  });

  it("explains no network during the pull", () => {
    expect(
      classifyUpdateFailure("pull", [
        "fatal: unable to access 'https://github.com/x/y/': Could not resolve host",
      ]),
    ).toContain("internet connection");
  });

  it("explains a timeout and a git remote that wants a password", () => {
    expect(
      classifyUpdateFailure("install", ["The update took longer than 15 minutes and was stopped."]),
    ).toBe("The update took too long and was stopped.");
    expect(
      classifyUpdateFailure("pull", ["fatal: could not read Username: terminal prompts disabled"]),
    ).toContain("without asking for a password");
  });

  it("explains a missing git", () => {
    expect(classifyUpdateFailure(null, ["git is required to update but was not found."])).toContain(
      "git isn't installed",
    );
  });

  it("separates a network npm failure from any other npm failure", () => {
    expect(classifyUpdateFailure("install", ["npm error code ENOTFOUND"])).toContain(
      "couldn't download",
    );
    expect(classifyUpdateFailure("install", ["npm error code ERESOLVE"])).toBe(
      "npm install failed. The log below shows why.",
    );
  });

  it("explains a missing SQLite binary, even after npm's own network warnings", () => {
    expect(
      classifyUpdateFailure("install", [
        "npm warn network retrying",
        "better-sqlite3 can't open a database: Could not locate the bindings file. Tried:",
      ]),
    ).toContain("npm rebuild better-sqlite3");
  });

  it("names setup and generic failures", () => {
    expect(classifyUpdateFailure("setup", ["boom"])).toContain("Setup failed");
    expect(classifyUpdateFailure("pull", ["boom"])).toContain("Downloading the new code failed");
    expect(classifyUpdateFailure(null, [])).toContain("The update failed");
  });
});

describe("resolveRestartMode", () => {
  it("treats an unflagged process as a foreground server", () => {
    expect(resolveRestartMode({}, "darwin")).toBe("manual");
    expect(resolveRestartMode({}, "win32")).toBe("manual");
    expect(resolveRestartMode({}, "linux")).toBe("manual");
  });

  it("exits for the supervisor when the service flag is set", () => {
    expect(resolveRestartMode({ JOB_HUNTER_SUPERVISED: "1" }, "darwin")).toBe("exit");
    expect(resolveRestartMode({ JOB_HUNTER_SUPERVISED: "1" }, "linux")).toBe("exit");
  });

  it("restarts the scheduled task on Windows", () => {
    expect(resolveRestartMode({ JOB_HUNTER_SUPERVISED: "1" }, "win32")).toBe("windows-task");
  });

  it("recognises a macOS agent installed before the flag existed", () => {
    expect(resolveRestartMode({ XPC_SERVICE_NAME: "com.job-hunter.dashboard" }, "darwin")).toBe(
      "exit",
    );
    expect(resolveRestartMode({ XPC_SERVICE_NAME: "com.apple.Terminal" }, "darwin")).toBe("manual");
    expect(resolveRestartMode({ XPC_SERVICE_NAME: "com.job-hunter.dashboard" }, "linux")).toBe(
      "manual",
    );
  });

  it("ignores other flag values", () => {
    expect(resolveRestartMode({ JOB_HUNTER_SUPERVISED: "yes" }, "darwin")).toBe("manual");
  });
});

describe("manualUpdateCommand", () => {
  it("picks the script for the platform", () => {
    expect(manualUpdateCommand("win32")).toBe("./update.ps1");
    expect(manualUpdateCommand("darwin")).toBe("./update.sh");
    expect(manualUpdateCommand("linux")).toBe("./update.sh");
  });
});

describe("UpdateJobManager", () => {
  it("starts idle and reports how it will restart", () => {
    expect(manager("manual").jobs.getStatus()).toMatchObject({
      state: "idle",
      restart: "manual",
      manualCommand: "./update.sh",
    });
    expect(manager("exit").jobs.getStatus().restart).toBe("automatic");
    expect(manager("windows-task").jobs.getStatus().restart).toBe("automatic");
  });

  it("tracks the current step from the script output while running", async () => {
    const { jobs } = manager();
    let finish!: () => void;
    jobs.start(
      (onLine) =>
        new Promise((resolve) => {
          onLine("Pulling the latest version…");
          onLine("Refreshing dependencies…");
          finish = () => resolve({ exitCode: 0 });
        }),
    );
    expect(jobs.getStatus()).toMatchObject({
      state: "running",
      step: "install",
      message: "Installing dependencies…",
    });
    expect(jobs.isBusy()).toBe(true);
    finish();
    await settle(jobs);
  });

  it("is single-flight", () => {
    const { jobs } = manager();
    expect(jobs.start(() => new Promise(() => {}))).toBe(true);
    expect(jobs.start(scripted([], 0))).toBe(false);
  });

  it("finishes as done and asks for a manual restart in foreground mode", async () => {
    const onUpdated = vi.fn();
    const { jobs, restart } = manager("manual", { onUpdated });
    jobs.start(scripted(SUCCESS_LINES, 0));
    const status = await settle(jobs);
    expect(status.state).toBe("done");
    expect(status.message).toContain("Restart job-hunter");
    expect(status.finishedAt).not.toBeNull();
    expect(onUpdated).toHaveBeenCalledOnce();
    expect(restart).not.toHaveBeenCalled();
    // The code on disk is new: stay busy (no scans, no second update) until a restart.
    expect(jobs.isBusy()).toBe(true);
    expect(jobs.start(scripted([], 0))).toBe(false);
  });

  it("moves to restarting and calls restart when supervised", async () => {
    vi.useFakeTimers();
    const { jobs, restart } = manager("exit", { restartDelayMs: 1000 });
    jobs.start(scripted(SUCCESS_LINES, 0));
    await vi.advanceTimersByTimeAsync(0);
    expect(jobs.getStatus()).toMatchObject({
      state: "restarting",
      step: "restart",
      message: "Restarting job-hunter…",
    });
    expect(restart).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(restart).toHaveBeenCalledOnce();
  });

  it("reports a failed step with a plain-language error and the log tail", async () => {
    const onUpdated = vi.fn();
    const { jobs, restart } = manager("exit", { onUpdated });
    jobs.start(
      scripted(
        [
          "Pulling the latest version…",
          "error: Your local changes to the following files would be overwritten by merge:",
          "\tpackage.json",
        ],
        1,
      ),
    );
    const status = await settle(jobs);
    expect(status).toMatchObject({ state: "error", step: "pull", filesChanged: false });
    expect(status.error).toContain("Changes in your job-hunter folder");
    expect(status.log.at(-1)).toBe("\tpackage.json");
    expect(onUpdated).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
    // A failure leaves the server usable and lets the user retry.
    expect(jobs.isBusy()).toBe(false);
    expect(jobs.start(scripted(SUCCESS_LINES, 0))).toBe(true);
    expect(jobs.getStatus()).toMatchObject({ state: "running", error: null });
  });

  it("stays busy after a failure past the pull, but still allows a retry", async () => {
    const { jobs } = manager();
    jobs.start(
      scripted(["Pulling the latest version…", "Refreshing dependencies…", "npm error"], 1),
    );
    const status = await settle(jobs);
    expect(status).toMatchObject({ state: "error", step: "install", filesChanged: true });
    expect(jobs.isBusy()).toBe(true);
    expect(jobs.start(scripted(SUCCESS_LINES, 0))).toBe(true);
    expect(jobs.getStatus().filesChanged).toBe(false);
    expect(await settle(jobs)).toMatchObject({ state: "done" });
  });

  it("treats a killed script (no exit code) as a failure", async () => {
    const { jobs } = manager();
    jobs.start(scripted(["Re-running setup…"], null));
    expect(await settle(jobs)).toMatchObject({ state: "error", step: "setup" });
  });

  it("records a runner that can't start at all", async () => {
    const { jobs } = manager();
    jobs.start(async () => {
      throw new Error("spawn bash ENOENT");
    });
    const status = await settle(jobs);
    expect(status.state).toBe("error");
    expect(status.log).toContain("spawn bash ENOENT");
  });

  it("bounds the log tail, clips long lines and skips blank ones", async () => {
    const { jobs } = manager();
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i}`);
    jobs.start(scripted(["", "   ", ...lines, "x".repeat(1000)], 0));
    const { log } = await settle(jobs);
    expect(log).toHaveLength(40);
    expect(log[0]).toBe("line 21");
    expect(log.at(-1)).toHaveLength(401);
  });

  it("returns a copy of the status", () => {
    const { jobs } = manager();
    jobs.getStatus().log.push("tampered");
    expect(jobs.getStatus().log).toEqual([]);
  });
});
