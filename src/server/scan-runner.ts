import { runScan } from "@app/cli/commands";
import { style } from "@app/cli/style";
import { resolveScanFeeds } from "@app/discovery/feed/board-feed-settings";
import { resolvePostingFeed } from "@app/discovery/feed/resolve-feed";
import { resolveShareUrl } from "@app/discovery/sources/airtable";
import { PlaywrightSharedViewReader } from "@app/discovery/sources/airtable-playwright";
import { formatProgress } from "@app/domain/scan-progress";
import type { Warning } from "@app/domain/types";
import { fieldPackAreas } from "@app/matching/field-pack-settings";
import { HeuristicScorer } from "@app/matching/heuristic-scorer";
import { resolveScanFreshnessHours, settingsWithEnvKey } from "@app/matching/resolve-settings";
import { HttpFetcher } from "@app/net/fetcher";
import { PlaywrightRenderer } from "@app/net/playwright-renderer";
import { type ScanLog, startScanLog } from "@app/runtime/scan-log";
import type { Repository } from "@app/storage/repository";
import type { ScanRunner } from "./types";

/**
 * Production `ScanRunner` for the web server: the real discovery + scoring pipeline (browser +
 * live network), so it's integration-bound and smoke-only, like the Playwright wrappers it uses.
 * Mirrors the CLI's `scan` wiring. Missing preconditions throw, which the job manager records as
 * the job's error; structured progress (directory read, per-company, scoring) is forwarded through.
 */
export function createScanRunner(repo: Repository) {
  return (scope: "full" | "incremental"): ScanRunner =>
    async (onProgress) => {
      const profile = repo.getLatestProfile();
      if (!profile) throw new Error("No profile yet. Upload a resume first.");

      const scorer = HeuristicScorer.fromCatalog(repo);

      const fetcher = new HttpFetcher();
      // Hybrid remote mode when a feed is configured (mirrors the CLI scan wiring).
      const feed = resolvePostingFeed(repo, fetcher);
      const settings = settingsWithEnvKey(repo);

      const result = await withScanLog(scope, (scanLog) =>
        runScan(
          {
            repo,
            profile,
            scorer,
            ...(feed ? { feed } : {}),
            // The user's own job-board feeds, plus their field-pack areas' multi-company feeds and
            // job boards.
            boardFeeds: resolveScanFeeds(repo, fetcher, {
              packAreas: fieldPackAreas(repo),
              hybrid: Boolean(feed),
              roleKeywords: profile.roleKeywords,
              descriptionCache: repo,
            }),
            scope,
            // An incremental scan skips companies re-crawled within the freshness window; a full scan
            // re-crawls everything, so the window doesn't apply.
            ...(scope === "incremental"
              ? { freshnessHours: resolveScanFreshnessHours(settings) }
              : {}),
            // Update the job status snapshot AND echo each step to the server console, so progress is
            // followable in the `serve`/`dev` terminal (not just the dashboard).
            onProgress: (event) => {
              onProgress(event);
              scanLog.progress(event);
              console.log(`${style.dim("[scan]")} ${formatProgress(event)}`);
            },
            discoverDeps: {
              descriptionCache: repo,
              fetcher,
              renderer: new PlaywrightRenderer(),
              sharedViewReader: new PlaywrightSharedViewReader(),
              shareUrl: resolveShareUrl(),
              trackedCompanies: repo.listTrackedCompanies(),
              settings,
            },
          },
          // Discovery warnings still reach the console for visibility.
          (message) => {
            scanLog.message(message);
            console.log(`${style.dim("[scan]")} ${message}`);
          },
        ),
      );

      return { count: result.count, warnings: result.warnings };
    };
}

/**
 * Scoped scan runner for `POST /api/scan/retry-failed`: crawls only the companies currently in the
 * "needs attention" list (repeated per-company failures), not the full directory. Mirrors
 * `createScanRunner` but fixes `trackedCompanies`/`sources` to the scoped list.
 */
export function createRetryFailedScanRunner(repo: Repository): ScanRunner {
  return async (onProgress) => {
    const profile = repo.getLatestProfile();
    if (!profile) throw new Error("No profile yet. Upload a resume first.");

    const needsAttention = repo.listNeedsAttention();
    if (needsAttention.length === 0) {
      return { count: 0, warnings: [] };
    }

    const scorer = HeuristicScorer.fromCatalog(repo);
    const fetcher = new HttpFetcher();
    const feed = resolvePostingFeed(repo, fetcher);

    const result = await withScanLog("retry", (scanLog) =>
      runScan(
        {
          repo,
          profile,
          scorer,
          ...(feed ? { feed } : {}),
          scope: "retry",
          onProgress: (event) => {
            onProgress(event);
            scanLog.progress(event);
            console.log(`${style.dim("[scan]")} ${formatProgress(event)}`);
          },
          discoverDeps: {
            descriptionCache: repo,
            fetcher,
            renderer: new PlaywrightRenderer(),
            sharedViewReader: new PlaywrightSharedViewReader(),
            shareUrl: resolveShareUrl(),
            trackedCompanies: needsAttention.map((c) => ({
              careersUrl: c.careersUrl,
              name: c.company,
            })),
            sources: [],
            settings: settingsWithEnvKey(repo),
          },
        },
        (message) => {
          scanLog.message(message);
          console.log(`${style.dim("[scan]")} ${message}`);
        },
      ),
    );

    return { count: result.count, warnings: result.warnings };
  };
}

/**
 * Run a scan with a run log under `<data dir>/logs` (the newest few are kept): records the outcome
 * and every warning on success, or the error on failure (which is re-thrown for the job manager).
 */
async function withScanLog<T extends { count: number; warnings: Warning[] }>(
  scope: string,
  run: (scanLog: ScanLog) => Promise<T>,
): Promise<T> {
  const scanLog = startScanLog({ scope });
  try {
    const result = await run(scanLog);
    scanLog.warnings(result.warnings);
    scanLog.finish({ count: result.count, warnings: result.warnings.length });
    if (scanLog.path) console.log(`${style.dim("[scan]")} Run log: ${scanLog.path}`);
    return result;
  } catch (error) {
    scanLog.fail(error);
    throw error;
  }
}
