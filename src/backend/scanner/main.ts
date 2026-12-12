import { applyPendingMigrations, migrationSummary } from "@app/backend/apply-migrations";
import { PostgresScanStore } from "@app/backend/postgres-scan-store";
import {
  SubmittedCompaniesSource,
  submittedCompaniesQuery,
} from "@app/backend/submitted-companies-source";
import { resolvePackFeeds, usaJobsCredentials } from "@app/discovery/feed/pack-feeds";
import { resolveShareUrl } from "@app/discovery/sources/airtable";
import { PlaywrightSharedViewReader } from "@app/discovery/sources/airtable-playwright";
import { LEAD_SOURCES } from "@app/discovery/sources/registry";
import { formatProgress } from "@app/domain/scan-progress";
import type { SettingsReader } from "@app/matching/resolve-settings";
import { errorMessage } from "@app/net/error-message";
import { HttpFetcher } from "@app/net/fetcher";
import { PlaywrightRenderer } from "@app/net/playwright-renderer";
import postgres from "postgres";
import { runScannerOnce } from "./run-once";

/**
 * Production entrypoint for the hosted scanner worker (smoke-only, like the Playwright wrappers and
 * the Postgres store it uses). Runs ONE full sourcing pass against Postgres and exits, so a scheduler
 * (Fly.io/Railway cron or a GitHub Action) can invoke it on an interval. Crawls with a real browser +
 * live network, so it must run in a container with Chromium — never a serverless function.
 *
 * Env: DATABASE_URL (service-role Postgres connection, required); JOB_HUNTER_POSTING_RETENTION_DAYS
 * (optional, days to keep expired postings before deleting them; default 30, 0 disables);
 * JOB_HUNTER_USAJOBS_API_KEY and
 * JOB_HUNTER_USAJOBS_EMAIL (optional, both needed to read USAJobs for the field packs). See
 * docs/backend/worker-runbook.md.
 */

/**
 * How long an expired posting is kept before the worker deletes it. Expired rows are never served
 * (the feed is live-only) and are most of the database's size, so without pruning the hosted DB grows
 * without bound. `0` disables pruning; an unset or non-numeric value falls back to the default.
 */
const DEFAULT_RETENTION_DAYS = 30;
const retentionEnv = process.env.JOB_HUNTER_POSTING_RETENTION_DAYS?.trim();
const parsedRetention = retentionEnv ? Number(retentionEnv) : Number.NaN;
const retentionDays = Number.isFinite(parsedRetention) ? parsedRetention : DEFAULT_RETENTION_DAYS;

/** The worker has no per-user settings: it runs only shared sources (`runScannerOnce` drops personal
 *  ones like The Muse, so their leads never reach the public feed), and none of those read a key. */
const envSettings: SettingsReader = { getSetting: () => undefined };

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("[scanner] DATABASE_URL is required (service-role Postgres connection).");
    process.exitCode = 1;
    return;
  }

  const sql = postgres(url);
  const store = new PostgresScanStore(sql);
  try {
    // Self-heal the schema before crawling: apply any migrations not yet in the database's ledger
    // (supabase/migrations/, in version order). A fresh/rebuilt/drifted database is brought current on
    // this run instead of crashing on a missing column; an up-to-date one is a no-op.
    const summary = migrationSummary(await applyPendingMigrations(sql));
    if (summary) console.log(summary);
    // Move postings onto the current posting ids before the crawl writes any under them. A failure
    // degrades to a warning: the crawl still runs, and the next run retries.
    try {
      const rekeyed = await store.rekeyPostings();
      if (rekeyed.renamed + rekeyed.duplicates > 0) {
        console.log(
          `[scanner] posting ids: moved ${rekeyed.renamed}, ` +
            `expired ${rekeyed.duplicates} duplicate(s).`,
        );
      }
    } catch (error) {
      console.warn(
        `[scanner] ! [rekey] could not move postings onto current ids: ${errorMessage(error)}`,
      );
    }
    const fetcher = new HttpFetcher();
    const usaJobs = usaJobsCredentials();
    const outcome = await runScannerOnce({
      store,
      // Every field pack's multi-company feeds; each user's scan keeps only their own packs.
      packFeeds: resolvePackFeeds({
        packs: "all",
        fetcher,
        ...(usaJobs ? { usaJobs } : {}),
      }),
      discoverDeps: {
        // Reuse cached job descriptions (Workday) so unchanged jobs aren't refetched every run.
        descriptionCache: store,
        fetcher,
        renderer: new PlaywrightRenderer(),
        sharedViewReader: new PlaywrightSharedViewReader(),
        shareUrl: resolveShareUrl(),
        settings: envSettings,
        // The shared directory sources, plus companies an operator added through the private admin
        // view (`submitted_companies`). Last in order, so a directory lead wins a URL collision.
        sources: [...LEAD_SOURCES, new SubmittedCompaniesSource(submittedCompaniesQuery(sql))],
      },
      onProgress: (event) => console.log(`[scanner] ${formatProgress(event)}`),
    });
    console.log(
      `[scanner] done: wrote ${outcome.postings.length} posting(s); ` +
        `directory +${outcome.newCompanies.length}/-${outcome.removedCompanies.length}; ` +
        `expired ${outcome.expired}.`,
    );
    for (const warning of outcome.warnings) {
      console.warn(`[scanner] ! [${warning.source}] ${warning.message}`);
    }
    // A lead source that couldn't be read (the directory was down) leaves its companies uncrawled.
    // Nothing of theirs expires, but the feed goes stale, so fail the run where someone will see it.
    if (outcome.failedLeadSources.length > 0) {
      console.error(
        `[scanner] lead source(s) failed: ${outcome.failedLeadSources.join(", ")}; ` +
          "their companies were not crawled this run.",
      );
      process.exitCode = 1;
    }
    // A source that found far fewer postings than in recent runs probably broke quietly (its warning is
    // above); fail the run so the alert fires instead of the feed thinning out unnoticed.
    if (outcome.yieldDrops.length > 0) {
      console.error(
        `[scanner] source(s) found far fewer postings: ${outcome.yieldDrops.join(", ")}.`,
      );
      process.exitCode = 1;
    }
    // Prune after the scan has persisted: a failure here must never cost the run its feed, so it
    // degrades to a warning (the next run retries).
    try {
      const pruned = await store.pruneExpiredPostings(retentionDays);
      console.log(
        retentionDays > 0
          ? `[scanner] pruned ${pruned} posting(s) expired more than ${retentionDays} day(s) ago.`
          : "[scanner] posting pruning disabled (JOB_HUNTER_POSTING_RETENTION_DAYS=0).",
      );
    } catch (error) {
      console.warn(`[scanner] ! [prune] could not prune expired postings: ${errorMessage(error)}`);
    }
  } finally {
    await sql.end();
  }
}

main().catch((error) => {
  console.error("[scanner] failed:", error);
  process.exitCode = 1;
});
