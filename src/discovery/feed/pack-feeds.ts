import { isPackActive, type PackModes, parsePackModes } from "@app/domain/field-packs";
import type { JobPosting } from "@app/domain/types";
import type { SettingsReader } from "@app/matching/resolve-settings";
import { FIELD_PACKS_SETTING } from "@app/matching/settings-keys";
import type { Fetcher } from "@app/net/fetcher";
import feeds from "../sources/data/field-pack-feeds.json";
import { JobicyFeed, type JobicyQuery } from "./jobicy";
import type { PostingFeed } from "./posting-feed";
import { type UsaJobsCredentials, UsaJobsFeed } from "./usajobs";

/** The bundled list: per provider, pack id → that provider's query for the field. */
export type PackFeedList = {
  version: number;
  jobicy: Record<string, JobicyQuery>;
  usajobs: Record<string, { series: string[] }>;
};

export const PACK_FEEDS: PackFeedList = feeds;

/** Providers whose postings carry a `<provider>:<pack>` source. */
export const PACK_FEED_PROVIDERS = ["jobicy", "usajobs"] as const;
export type PackFeedProvider = (typeof PACK_FEED_PROVIDERS)[number];

export function packFeedSource(provider: PackFeedProvider, packId: string): string {
  return `${provider}:${packId}`;
}

/** The field pack a pack-feed posting came from, or undefined for any other source. */
export function packOfFeedSource(source: string): string | undefined {
  const [provider, packId] = source.split(":");
  return packId && (PACK_FEED_PROVIDERS as readonly string[]).includes(provider ?? "")
    ? packId
    : undefined;
}

/**
 * USAJobs credentials from the environment (`JOB_HUNTER_USAJOBS_API_KEY` and
 * `JOB_HUNTER_USAJOBS_EMAIL`, the email the key was issued to). Both are needed; USAJobs requires
 * the email as the User-Agent, so it is never guessed or filled in.
 */
export function usaJobsCredentials(
  env: Record<string, string | undefined> = process.env,
): UsaJobsCredentials | undefined {
  const apiKey = env.JOB_HUNTER_USAJOBS_API_KEY?.trim();
  const email = env.JOB_HUNTER_USAJOBS_EMAIL?.trim();
  return apiKey && email ? { apiKey, email } : undefined;
}

export type PackFeedOptions = {
  /** `"active"`: packs active in the user's config (local scans). `"all"`: every pack (hosted). */
  scope: "active" | "all";
  settings: SettingsReader;
  fetcher: Fetcher;
  /**
   * Hybrid scans already get Jobicy's postings for every pack from the shared feed, so they skip
   * it here. USAJobs needs a key, so it's read locally whenever the user set one.
   */
  hybrid?: boolean;
  usaJobs?: UsaJobsCredentials;
  list?: PackFeedList;
};

/**
 * Multi-company job sources per field pack (`data/field-pack-feeds.json`): Jobicy's free remote-jobs
 * API by industry or keyword, and USAJobs by occupational series when a key is configured. Each feed
 * stamps `<provider>:<pack>` as the posting source so hybrid scans can filter the shared feed by the
 * user's packs (`isInactivePackFeedPosting`).
 */
export function resolvePackFeeds(opts: PackFeedOptions): PostingFeed[] {
  const list = opts.list ?? PACK_FEEDS;
  const modes = parsePackModes(opts.settings.getSetting(FIELD_PACKS_SETTING));
  const wanted = (packId: string) => opts.scope === "all" || isPackActive(packId, modes);
  const result: PostingFeed[] = [];
  if (!opts.hybrid) {
    for (const [packId, query] of Object.entries(list.jobicy)) {
      if (wanted(packId)) {
        result.push(new JobicyFeed(packFeedSource("jobicy", packId), query, opts.fetcher));
      }
    }
  }
  if (opts.usaJobs) {
    for (const [packId, { series }] of Object.entries(list.usajobs)) {
      if (wanted(packId)) {
        result.push(
          new UsaJobsFeed(packFeedSource("usajobs", packId), series, opts.usaJobs, opts.fetcher),
        );
      }
    }
  }
  return result;
}

/** Whether a shared-feed posting came from a pack feed for a pack the user hasn't turned on. */
export function isInactivePackFeedPosting(posting: JobPosting, modes: PackModes): boolean {
  const packId = packOfFeedSource(posting.source);
  return packId !== undefined && !isPackActive(packId, modes);
}
