import { appendFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { formatProgress, type ScanProgressEvent } from "@app/domain/scan-progress";
import type { Warning } from "@app/domain/types";
import { errorMessage } from "@app/net/error-message";
import { type PathOptions, resolveDataDir } from "./paths";

/** How many run logs to keep; older ones are pruned when a new run starts. */
export const SCAN_LOG_KEEP = 5;

const PREFIX = "scan-";
const SUFFIX = ".log";

/** `<data dir>/logs` — where per-run scan logs live, next to the DB. */
export function resolveLogsDir(opts: PathOptions = {}): string {
  return join(resolveDataDir(opts), "logs");
}

export type ScanLog = {
  /** Absolute path of this run's log file, or `undefined` if the log couldn't be created. */
  readonly path: string | undefined;
  progress(event: ScanProgressEvent): void;
  message(text: string): void;
  warnings(warnings: readonly Warning[]): void;
  finish(summary: { count: number; warnings: number }): void;
  fail(error: unknown): void;
};

/**
 * A plain-text log of one scan run (progress, every warning with its careers URL, and the outcome),
 * written as the scan goes so an interrupted run still leaves a trail. Starting a run prunes all but
 * the newest `keep` logs. Logging is best-effort: any filesystem error disables the log for the rest
 * of the run rather than failing the scan.
 */
export function startScanLog(opts: {
  scope: string;
  dir?: string;
  keep?: number;
  now?: () => Date;
}): ScanLog {
  const now = opts.now ?? (() => new Date());
  const dir = opts.dir ?? resolveLogsDir();
  const keep = Math.max(1, opts.keep ?? SCAN_LOG_KEEP);
  const startedAt = now();
  // Colons aren't valid in Windows filenames; the ISO stamp still sorts chronologically.
  const stamp = startedAt.toISOString().replace(/:/g, "-");

  let path: string | undefined = join(dir, `${PREFIX}${stamp}${SUFFIX}`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    pruneScanLogs(dir, keep - 1);
    // Owner-only: logs aren't secret, but they're personal scan history on a possibly shared machine.
    appendFileSync(path, `scan started ${startedAt.toISOString()} (scope: ${opts.scope})\n`, {
      mode: 0o600,
    });
  } catch {
    path = undefined;
  }

  const elapsed = () => `+${((now().getTime() - startedAt.getTime()) / 1000).toFixed(1)}s`;
  const write = (text: string) => {
    if (!path) return;
    try {
      appendFileSync(path, `${elapsed()} ${stripVTControlCharacters(text)}\n`);
    } catch {
      path = undefined;
    }
  };

  return {
    get path() {
      return path;
    },
    progress: (event) => write(formatProgress(event)),
    message: (text) => write(text),
    warnings: (warnings) => {
      write(`${warnings.length} warning(s)`);
      for (const w of warnings) {
        write(`! [${w.source}] ${w.message}${w.careersUrl ? ` — ${w.careersUrl}` : ""}`);
      }
    },
    finish: ({ count, warnings }) =>
      write(`scan finished: ${count} posting(s), ${warnings} warning(s)`),
    fail: (error) => write(`scan failed: ${errorMessage(error)}`),
  };
}

/** Delete all but the newest `keep` scan logs in `dir`. Names sort chronologically. */
export function pruneScanLogs(dir: string, keep: number): void {
  const logs = readdirSync(dir)
    .filter((name) => name.startsWith(PREFIX) && name.endsWith(SUFFIX))
    .sort();
  for (const name of logs.slice(0, Math.max(0, logs.length - keep))) {
    rmSync(join(dir, name), { force: true });
  }
}
