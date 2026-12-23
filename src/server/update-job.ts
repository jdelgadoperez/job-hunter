import { errorMessage } from "@app/net/error-message";

/**
 * The phases `update.sh` / `update.ps1` walk through, plus the server's own restart afterwards.
 * Detected from the scripts' progress lines (see `stepFromLine`), so the scripts stay the single
 * source of truth for what an update does.
 */
export type UpdateStep = "pull" | "install" | "setup" | "restart";

export type UpdateJobState = "idle" | "running" | "restarting" | "done" | "error";

/**
 * How the server gets onto the new code once the update script succeeds:
 * - `exit`: a supervisor (the macOS launchd agent, `KeepAlive`) restarts the process when it exits.
 * - `windows-task`: the Windows scheduled task doesn't restart on exit, so a detached helper
 *   starts the task again once this process is gone.
 * - `manual`: nothing supervises the process (`job-hunter serve` / `npm run serve` in a terminal);
 *   the user restarts it themselves.
 */
export type RestartMode = "exit" | "windows-task" | "manual";

/** A serializable snapshot of the update job, polled via `GET /api/update/status`. */
export type UpdateJobStatus = {
  state: UpdateJobState;
  /** The step in progress (or the one that failed), null before the script reports one. */
  step: UpdateStep | null;
  /** Latest human-readable status line, or null before the first run. */
  message: string | null;
  /** The last lines of the script's output (bounded), newest last. */
  log: string[];
  /** Plain-language failure summary when `state` is "error". */
  error: string | null;
  /**
   * True when the update failed after `git pull` had already replaced the code on disk (the
   * install or setup step). The process still runs the old code, but scans and scores stay paused
   * until a retry finishes the update.
   */
  filesChanged: boolean;
  /** Whether the server restarts itself after a successful update, or the user has to. */
  restart: "automatic" | "manual";
  /** The command that runs the same update by hand, shown as the fallback. */
  manualCommand: string;
  startedAt: string | null;
  finishedAt: string | null;
};

/**
 * The update seam: runs the update script, reporting each output line, and resolves with its exit
 * code. Production spawns the real script (`update-runner.ts`); tests inject a fake.
 */
export type UpdateRunner = (onLine: (line: string) => void) => Promise<{ exitCode: number | null }>;

export type UpdateJobOptions = {
  restartMode: RestartMode;
  /** `./update.sh` or `./update.ps1`, by platform (see `manualUpdateCommand`). */
  manualCommand: string;
  /** Get the process onto the new code (exit for the supervisor, or start a helper, then exit). */
  restart: () => void;
  /** Called after a successful update, before any restart (e.g. to drop the cached version check). */
  onUpdated?: () => void;
  /** How long to keep reporting "restarting" before `restart()` runs, so a poll can see it. */
  restartDelayMs?: number;
};

/** How many output lines to keep for the status log tail. */
const MAX_LOG_LINES = 40;
/** Clip very long lines (npm can print huge ones) so the status payload stays small. */
const MAX_LINE_LENGTH = 400;
const DEFAULT_RESTART_DELAY_MS = 1500;

/**
 * Map one line of script output to the step it starts, or null for ordinary output. Keyed off the
 * progress lines both `update.sh` and `update.ps1` print before each phase; keep them in step.
 */
export function stepFromLine(line: string): UpdateStep | null {
  const text = line.trim();
  if (text.startsWith("Pulling the latest version")) return "pull";
  if (text.startsWith("Refreshing dependencies")) return "install";
  if (text.startsWith("Re-running setup")) return "setup";
  return null;
}

const STEP_MESSAGES: Record<UpdateStep, string> = {
  pull: "Downloading the latest version…",
  install: "Installing dependencies…",
  setup: "Rebuilding the dashboard…",
  restart: "Restarting job-hunter…",
};

/**
 * Turn a failed update into a plain-language explanation of what went wrong, from the step that
 * failed and the script's output. Pure, so each common failure is unit-tested.
 */
export function classifyUpdateFailure(step: UpdateStep | null, log: readonly string[]): string {
  const text = log.join("\n");
  if (/took longer than .* and was stopped/i.test(text)) {
    return "The update took too long and was stopped.";
  }
  if (/git is required/i.test(text)) {
    return "git isn't installed or isn't on your PATH, so the update can't download new code.";
  }
  if (
    /would be overwritten|local changes|not possible to fast-forward|diverged|unmerged files|uncommitted/i.test(
      text,
    )
  ) {
    return "Changes in your job-hunter folder block the update. Run `git status` there to see them, then commit, stash or discard them and try again.";
  }
  if (
    (step === null || step === "pull") &&
    /could not resolve host|unable to access|could not read from remote|network is unreachable|timed out|connection refused|terminal prompts disabled|authentication failed|permission denied \(publickey/i.test(
      text,
    )
  ) {
    return "Couldn't download the update from the git remote. Check your internet connection (and that git can reach the remote without asking for a password), then try again.";
  }
  if (step === "install") {
    if (/better-sqlite3 can't open a database/i.test(text)) {
      return "The update installed, but its SQLite module doesn't load. Run `npm rebuild better-sqlite3` in your job-hunter folder, then run the update again.";
    }
    if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|ECONNREFUSED|network/i.test(text)) {
      return "npm couldn't download the new dependencies. Check your internet connection and try again.";
    }
    return "npm install failed. The log below shows why.";
  }
  if (step === "setup")
    return "Setup failed after the new code was downloaded. The log below shows why.";
  if (step === "pull") return "Downloading the new code failed. The log below shows why.";
  return "The update failed. The log below shows why.";
}

/**
 * Decide how to restart after an update, from how this process was started. The service
 * definitions set `JOB_HUNTER_SUPERVISED=1`; macOS agents installed before that flag existed are
 * still recognised by the `XPC_SERVICE_NAME` launchd sets to the job's label. Anything else is
 * treated as an unsupervised foreground server.
 */
export function resolveRestartMode(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): RestartMode {
  const supervised =
    env.JOB_HUNTER_SUPERVISED === "1" ||
    (platform === "darwin" && env.XPC_SERVICE_NAME === "com.job-hunter.dashboard");
  if (!supervised) return "manual";
  return platform === "win32" ? "windows-task" : "exit";
}

/** The by-hand update command for this platform, shown as the fallback. */
export function manualUpdateCommand(platform: NodeJS.Platform): string {
  return platform === "win32" ? "./update.ps1" : "./update.sh";
}

function idleStatus(restart: UpdateJobStatus["restart"], manualCommand: string): UpdateJobStatus {
  return {
    state: "idle",
    step: null,
    message: null,
    log: [],
    error: null,
    filesChanged: false,
    restart,
    manualCommand,
    startedAt: null,
    finishedAt: null,
  };
}

/**
 * Runs the update script in the background, one at a time, exposing a pollable status snapshot.
 * Mirrors `ScanJobManager`. Once an update starts the job never returns to idle in this process:
 * a successful update ends in a restart (or asks the user for one), and a failed one stays in
 * "error" until the user retries. Pure orchestration over the injected runner and restart hook.
 */
export class UpdateJobManager {
  private status: UpdateJobStatus;

  constructor(private readonly options: UpdateJobOptions) {
    this.status = idleStatus(
      options.restartMode === "manual" ? "manual" : "automatic",
      options.manualCommand,
    );
  }

  getStatus(): UpdateJobStatus {
    return { ...this.status, log: [...this.status.log] };
  }

  /**
   * True from the moment an update starts until this process is replaced: while it runs, while the
   * server restarts onto it, after a manual-restart update has finished ("done"), and after a
   * failure past the pull step. In each case the code or `node_modules` on disk no longer match
   * what this process loaded, so scans and scores are refused (a lazily loaded module would come
   * from the new tree).
   */
  isBusy(): boolean {
    if (this.status.state === "error") return this.status.filesChanged;
    return this.status.state !== "idle";
  }

  /**
   * Start an update in the background. Returns false (and changes nothing) while one is running,
   * restarting, or finished and waiting for a manual restart. A failed update can be retried.
   */
  start(runner: UpdateRunner): boolean {
    const state = this.status.state;
    if (state === "running" || state === "restarting" || state === "done") return false;
    this.status = {
      ...idleStatus(this.status.restart, this.status.manualCommand),
      state: "running",
      message: "Starting the update…",
      startedAt: new Date().toISOString(),
    };
    void this.run(runner);
    return true;
  }

  private async run(runner: UpdateRunner): Promise<void> {
    let exitCode: number | null;
    try {
      ({ exitCode } = await runner((line) => this.onLine(line)));
    } catch (error) {
      this.onLine(errorMessage(error));
      this.fail();
      return;
    }
    if (exitCode !== 0) {
      this.fail();
      return;
    }
    this.options.onUpdated?.();
    const finishedAt = new Date().toISOString();
    if (this.options.restartMode === "manual") {
      this.status = {
        ...this.status,
        state: "done",
        message: "Update installed. Restart job-hunter to start using it.",
        finishedAt,
      };
      return;
    }
    this.status = {
      ...this.status,
      state: "restarting",
      step: "restart",
      message: STEP_MESSAGES.restart,
      finishedAt,
    };
    const timer = setTimeout(
      () => this.options.restart(),
      this.options.restartDelayMs ?? DEFAULT_RESTART_DELAY_MS,
    );
    timer.unref?.();
  }

  private fail(): void {
    this.status = {
      ...this.status,
      state: "error",
      error: classifyUpdateFailure(this.status.step, this.status.log),
      filesChanged: this.status.step === "install" || this.status.step === "setup",
      finishedAt: new Date().toISOString(),
    };
  }

  private onLine(raw: string): void {
    const line = raw.replace(/\s+$/, "");
    if (line === "") return;
    const step = stepFromLine(line);
    if (step) this.status = { ...this.status, step, message: STEP_MESSAGES[step] };
    const clipped = line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)}…` : line;
    this.status.log = [...this.status.log, clipped].slice(-MAX_LOG_LINES);
  }
}
