import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { style } from "@app/cli/style";
import { profileFromResume, resumeAiClientFor } from "@app/profile/resume-profile";
import { ensureDataDir, resolveDbPath, resolveDocsDir } from "@app/runtime/paths";
import { prepareSkillDictionary } from "@app/runtime/setup-config";
import { getUpdateStatus } from "@app/runtime/update-check";
import type { UpdateStatus } from "@app/runtime/version";
import { Repository } from "@app/storage/repository";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Hono } from "hono";
import { onShutdown, type SignalTarget } from "../cli/signals";
import { createApp } from "./app";
import { classifyListenError } from "./listen-error";
import { ScanJobManager } from "./scan-job";
import { createRetryFailedScanRunner, createScanRunner } from "./scan-runner";
import { ScoreJobManager } from "./score-job";
import { createScoreRun, previewScore } from "./score-runner";
import type { ScanRunner } from "./types";
import {
  manualUpdateCommand,
  type RestartMode,
  resolveRestartMode,
  UpdateJobManager,
} from "./update-job";
import { canSelfUpdate, createScriptUpdateRunner, updateScriptCommand } from "./update-runner";

// The built dashboard lives at <repo>/web/dist relative to this file (src/server/serve.ts).
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIST_DIR = join(REPO_ROOT, "web", "dist");

/**
 * Mount the built React app: static assets plus an SPA fallback to index.html. If the app hasn't
 * been built yet, serve a one-line hint instead of 404ing the root. The API routes are already
 * registered on `app`, so they win over these catch-alls.
 */
function mountDashboard(app: Hono): void {
  const indexPath = join(DIST_DIR, "index.html");
  if (!existsSync(indexPath)) {
    app.get("/", (c) =>
      c.html(
        "<h1>job-hunter</h1><p>The dashboard isn't built yet. Run <code>npm run build:web</code>, then reload.</p>",
      ),
    );
    return;
  }
  // serveStatic resolves `root` relative to cwd, so translate the absolute dist path.
  const root = relative(process.cwd(), DIST_DIR) || ".";
  app.use("/*", serveStatic({ root }));
  const indexHtml = readFileSync(indexPath, "utf8");
  app.get("/*", (c) => {
    if (c.req.path.startsWith("/api/")) return c.json({ error: "not found" }, 404);
    return c.html(indexHtml);
  });
}

export type ServeOptions = {
  /** Port to listen on. Defaults to 48373. */
  port?: number;
  /** Open the dashboard in the default browser on launch. Defaults to true. */
  open?: boolean;
  /** Auto-refresh interval in hours. 0 disables the scheduler. Defaults to 6. */
  refreshHours?: number;
};

// A high, uncommon port in the private range so the dashboard doesn't collide with well-known
// services. (4317 — the previous default — is the OTLP/gRPC telemetry port used by OpenTelemetry
// collectors and tools like OrbStack, which caused a bind conflict.)
const DEFAULT_PORT = 48373;
const LOOPBACK_HOST = "127.0.0.1";
const DEFAULT_REFRESH_HOURS = 6;
const UPDATE_CHECK_TTL_MS = 60 * 60 * 1000;

// The update check shells out to git + network, so cache it for an hour rather than per request.
let updateCache: { at: number; value: UpdateStatus } | null = null;
async function cachedUpdateStatus(): Promise<UpdateStatus> {
  if (updateCache && Date.now() - updateCache.at < UPDATE_CHECK_TTL_MS) return updateCache.value;
  const value = await getUpdateStatus();
  updateCache = { at: Date.now(), value };
  return value;
}

/** Grace period for a clean shutdown before a post-update restart forces the process out. */
const RESTART_EXIT_GRACE_MS = 5000;

/**
 * Windows only: the scheduled task doesn't restart when its process exits cleanly, so hand off to
 * a detached helper that waits for this process to end and then starts the task again.
 */
function spawnTaskRestartHelper(): void {
  const helper = join(REPO_ROOT, "scripts", "service", "restart-after-exit.ps1");
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper];
  const child = spawn("powershell.exe", [...args, "-ParentPid", String(process.pid)], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", (error) => {
    console.error("Couldn't start the restart helper; run ./service-restart.ps1.", error);
  });
  child.unref();
}

/**
 * Leave the process so its supervisor brings it back on the updated code. Closes the listener and
 * the refresh timer like a normal shutdown; a supervisor only restarts us once we're gone, so a
 * lingering handle (an open keep-alive poll) gets a short grace period and then a forced exit.
 */
function restartAfterUpdate(
  mode: RestartMode,
  server: { close(): void; closeAllConnections?: () => void },
  timer: NodeJS.Timeout | undefined,
): void {
  if (mode === "manual") return;
  console.log("Update installed. Restarting job-hunter on the new version…");
  if (mode === "windows-task") spawnTaskRestartHelper();
  if (timer) clearInterval(timer);
  server.close();
  server.closeAllConnections?.();
  process.exitCode = 0;
  setTimeout(() => process.exit(0), RESTART_EXIT_GRACE_MS).unref();
}

/** Best-effort, cross-platform "open this URL in the default browser". Never throws. */
function openBrowser(url: string): void {
  const command =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(command, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    // Opening a browser is a convenience, not a requirement — the URL is logged regardless.
  }
}

/**
 * Wire graceful shutdown for the running dashboard: on SIGINT/SIGTERM, stop the refresh scheduler and
 * close the listener, then let the event loop drain and exit 0 (no `process.exit` — the repo never
 * force-exits). Pure over its injected resources so it unit-tests without binding a real port.
 */
export function registerServerShutdown(deps: {
  server: { close(): void };
  timer: NodeJS.Timeout | undefined;
  signals?: SignalTarget;
}): () => void {
  return onShutdown(() => {
    if (deps.timer) clearInterval(deps.timer);
    deps.server.close();
    process.exitCode = 0;
  }, deps.signals);
}

/**
 * Start the local web dashboard: open the SQLite-backed `Repository`, build the Hono app with the
 * real scan pipeline, and listen. Binds a port and launches a browser, so this is the integration
 * seam — `createApp` holds the unit-tested logic. Runs until the process is stopped.
 */
export function startServer(opts: ServeOptions = {}, signals: SignalTarget = process): void {
  ensureDataDir();
  const repo = new Repository(resolveDbPath(), { docsDir: resolveDocsDir() });
  prepareSkillDictionary(repo);
  const jobs = new ScanJobManager();
  const runScanForScope = createScanRunner(repo);
  const retryFailedScan = createRetryFailedScanRunner(repo);
  const scoreJobs = new ScoreJobManager();
  // The listener and refresh timer exist only after the app is built; the restart hook reads them
  // when an update finishes.
  let server: ReturnType<typeof serve> | undefined;
  let refreshTimer: NodeJS.Timeout | undefined;
  const restartMode = resolveRestartMode(process.env, process.platform);
  const updateJobs = new UpdateJobManager({
    restartMode,
    manualCommand: manualUpdateCommand(process.platform),
    onUpdated: () => {
      updateCache = null;
    },
    restart: () => {
      if (server) restartAfterUpdate(restartMode, server, refreshTimer);
    },
  });

  const app = createApp({
    repo,
    jobs,
    runScanForScope,
    retryFailedScan,
    scoreJobs,
    createScoreRun: createScoreRun(repo),
    previewScore: previewScore(repo),
    buildProfileFromText: (resumeText) =>
      profileFromResume(repo, resumeText, {
        aiClient: resumeAiClientFor(repo),
        onWarning: (message) => console.log(`${style.dim("[profile]")} ${message}`),
      }),
    getUpdateStatus: cachedUpdateStatus,
    updateJobs,
    createUpdateRun: () => {
      if (!canSelfUpdate(process.platform, REPO_ROOT)) return null;
      const run = createScriptUpdateRunner(
        updateScriptCommand(process.platform, REPO_ROOT),
        REPO_ROOT,
      );
      // Echo the script's output into the server log too, so a failed background-service update
      // can be diagnosed from dashboard.log after the page is gone.
      return async (onLine) => {
        console.log(`${style.dim("[update]")} Starting the update from the dashboard…`);
        try {
          const result = await run((line) => {
            console.log(`${style.dim("[update]")} ${line}`);
            onLine(line);
          });
          console.log(
            `${style.dim("[update]")} Update script exited with code ${result.exitCode}.`,
          );
          return result;
        } catch (error) {
          console.error(`${style.dim("[update]")} Couldn't run the update script:`, error);
          throw error;
        }
      };
    },
  });

  mountDashboard(app);
  refreshTimer = scheduleRefresh(
    jobs,
    updateJobs,
    runScanForScope,
    opts.refreshHours ?? DEFAULT_REFRESH_HOURS,
  );

  const port = opts.port ?? DEFAULT_PORT;
  // Bind to loopback only: this is an unauthenticated local-first dashboard, so it must not be
  // reachable from other machines on the network. (Omitting the host binds all interfaces.)
  server = serve({ fetch: app.fetch, port, hostname: LOOPBACK_HOST }, (info) => {
    const url = `http://localhost:${info.port}`;
    console.log(`job-hunter dashboard running at ${url}`);
    console.log("Press Ctrl+C to stop.");
    if (opts.open !== false) openBrowser(url);
  });

  // A listen failure (e.g. the port is taken) surfaces on the server's "error" event. Log a
  // human-readable line and exit non-zero so the OS-level service restarts us — this is what makes
  // the background service self-heal once the conflict clears.
  const listener = server;
  listener.on("error", (error: unknown) => {
    const verdict = classifyListenError(error, port);
    console.error(verdict.message);
    process.exitCode = 1;
    listener.close();
  });

  registerServerShutdown({ server: listener, timer: refreshTimer, signals });
}

/**
 * Periodically kick off a background scan so matches stay warm without a manual trigger. The job
 * manager is single-flight, so a tick that lands while a scan (or an update) is running is a no-op. A
 * non-positive interval disables the scheduler entirely.
 */
function scheduleRefresh(
  jobs: ScanJobManager,
  updateJobs: UpdateJobManager,
  runScanForScope: (scope: "full" | "incremental") => ScanRunner,
  hours: number,
): NodeJS.Timeout | undefined {
  if (!Number.isFinite(hours) || hours <= 0) return undefined;
  const intervalMs = hours * 60 * 60 * 1000;
  const timer = setInterval(() => {
    // Routine background refresh is incremental — don't re-crawl the whole directory each tick.
    // Skip ticks while an update is in flight (the code on disk is changing under us).
    if (!jobs.isRunning() && !updateJobs.isBusy()) jobs.start(runScanForScope("incremental"));
  }, intervalMs);
  // Don't let the scheduler alone keep the process alive (the listener already does).
  timer.unref();
  console.log(`Auto-refresh every ${hours}h (use --refresh-hours 0 to disable).`);
  return timer;
}
