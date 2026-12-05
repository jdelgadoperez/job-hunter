import { type ReactNode, useEffect, useRef, useState } from "react";
import type { UpdateJobStatus, VersionInfo } from "../api";
import { useStartUpdate, useUpdateJobStatus } from "../hooks";

/** After this long in "restarting", say so and point at the manual fallback. */
export const RESTART_TIMEOUT_MS = 90_000;

const STEP_LABELS: Record<NonNullable<UpdateJobStatus["step"]>, string> = {
  pull: "Step 1 of 3",
  install: "Step 2 of 3",
  setup: "Step 3 of 3",
  restart: "Restarting",
};

const solidButton =
  "rounded-md bg-on-primary px-2.5 py-0.5 text-sm font-medium text-primary hover:opacity-90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-on-primary/50 disabled:opacity-60";
const outlineButton =
  "rounded-md border border-on-primary/60 px-2.5 py-0.5 text-sm text-on-primary hover:bg-on-primary/10 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-on-primary/50";

function Code({ children }: { children: string }) {
  return <code className="font-mono">{children}</code>;
}

function commitsText(behind: number | null): string {
  if (behind === null) return "An update is available.";
  return `An update is available (${behind} new commit${behind === 1 ? "" : "s"}).`;
}

/**
 * The "update available" banner, with a one-click update: confirm, run the update scripts on the
 * server, follow progress, and reload once the server is back on the new version. A foreground
 * server can't restart itself, so there the banner asks the user to restart it instead of
 * reloading (the old process would serve a stale page against the rebuilt assets).
 */
const reloadPage = () => window.location.reload();

export function UpdateBanner({
  version,
  reload = reloadPage,
}: {
  version: VersionInfo | undefined;
  /** Injected so tests can observe the reload. */
  reload?: () => void;
}) {
  const status = useUpdateJobStatus();
  const start = useStartUpdate();
  const [confirming, setConfirming] = useState(false);
  const [slowRestart, setSlowRestart] = useState(false);
  const sawRestart = useRef(false);
  const state = status.data?.state ?? "idle";

  // Once this page has seen the server go into "restarting", any other answer comes from the new
  // process (a fresh server starts idle): reload onto it.
  useEffect(() => {
    if (state === "restarting") {
      sawRestart.current = true;
      const timer = setTimeout(() => setSlowRestart(true), RESTART_TIMEOUT_MS);
      return () => clearTimeout(timer);
    }
    if (sawRestart.current) {
      sawRestart.current = false;
      reload();
    }
    return undefined;
  }, [state, reload]);

  if (state === "idle" && !version?.updateAvailable) return null;
  const job = status.data;
  const manualCommand = job?.manualCommand ?? "./update.sh";

  let body: ReactNode;
  if (state === "running") {
    body = (
      <span>
        Updating job-hunter… {job?.step ? `${STEP_LABELS[job.step]}: ` : ""}
        {job?.message ?? ""}
      </span>
    );
  } else if (state === "restarting") {
    body = slowRestart ? (
      <span>
        Still restarting… This can take a minute. If the dashboard doesn't come back, start it again
        and reload this page.
      </span>
    ) : (
      <span>Update installed. Restarting job-hunter; this page reloads when it's back.</span>
    );
  } else if (state === "done") {
    body = (
      <span>
        Update installed. Stop job-hunter (Ctrl+C where it's running) and start it again, then
        reload this page.
      </span>
    );
  } else if (state === "error") {
    body = (
      <div className="space-y-1.5">
        <p>
          The update didn't finish. {job?.error}{" "}
          {job?.filesChanged
            ? "The new code is downloaded but not fully installed, so scans are paused until the update finishes."
            : "The dashboard is still running the previous version."}{" "}
          Try again, or run <Code>{manualCommand}</Code> in the job-hunter folder.
        </p>
        {job && job.log.length > 0 ? (
          <details className="mx-auto max-w-3xl text-left">
            <summary className="cursor-pointer text-center">Show the update log</summary>
            <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-surface p-2 text-fg font-mono text-xs whitespace-pre-wrap">
              {job.log.join("\n")}
            </pre>
          </details>
        ) : null}
        <button type="button" className={solidButton} onClick={() => setConfirming(true)}>
          Try again
        </button>
      </div>
    );
  } else {
    body = (
      <span>
        {commitsText(version?.behind ?? null)}{" "}
        <button type="button" className={solidButton} onClick={() => setConfirming(true)}>
          Update now
        </button>
      </span>
    );
  }

  if (confirming && (state === "idle" || state === "error")) {
    const after =
      job?.restart === "automatic"
        ? "Then it restarts and this page reloads."
        : job?.restart === "manual"
          ? "When it's done you'll restart job-hunter yourself."
          : "";
    body = (
      <span>
        Update job-hunter now? It downloads the new version, reinstalls dependencies and rebuilds
        the dashboard (a minute or two, scans can't run meanwhile). {after}{" "}
        <button
          type="button"
          className={solidButton}
          disabled={start.isPending}
          onClick={() =>
            start.mutate(undefined, {
              onSettled: () => setConfirming(false),
            })
          }
        >
          Update
        </button>{" "}
        <button type="button" className={outlineButton} onClick={() => setConfirming(false)}>
          Cancel
        </button>
      </span>
    );
  }

  return (
    <div aria-live="polite" className="bg-primary px-4 py-2 text-center text-sm text-on-primary">
      {body}
      {start.error && state !== "running" ? (
        <p className="mt-1">
          Couldn't start the update: {start.error.message} You can also run{" "}
          <Code>{manualCommand}</Code> in the job-hunter folder.
        </p>
      ) : null}
    </div>
  );
}
