import type { Fetcher } from "@app/net/fetcher";
import type { DescriptionCache } from "../description-cache";
import { isUnscrapableHost } from "../unscrapable";
import { JobBoardFeed, type JobBoardFeedConfig } from "./job-board-feed";
import { resolvePackBoards } from "./pack-boards";
import { resolvePackFeeds, usaJobsCredentials } from "./pack-feeds";
import type { PostingFeed } from "./posting-feed";

/** Settings key: a JSON array of `{ url, name? }` job-board feeds. */
export const BOARD_FEEDS_SETTING = "jobBoardFeeds";

type SettingsStore = {
  getSetting(key: string): string | undefined;
  setSetting(key: string, value: string): void;
};

/** The stored feeds; malformed entries (or a malformed setting) are ignored, never thrown. */
export function listBoardFeeds(settings: Pick<SettingsStore, "getSetting">): JobBoardFeedConfig[] {
  const raw = settings.getSetting(BOARD_FEEDS_SETTING);
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry): JobBoardFeedConfig[] => {
    const record = entry as { url?: unknown; name?: unknown };
    if (typeof record?.url !== "string") return [];
    return [
      {
        url: record.url,
        ...(typeof record.name === "string" && record.name ? { name: record.name } : {}),
      },
    ];
  });
}

/** A feed URL as stored: http(s) only, trimmed. Throws a readable error otherwise. */
export function normalizeBoardFeedUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error(`not a URL: ${input}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("feed URLs must start with http:// or https://");
  }
  if (isUnscrapableHost(url.toString())) {
    throw new Error(`job-hunter doesn't read ${url.hostname}; check that site by hand`);
  }
  return url.toString();
}

/** Add a feed (or rename one already added). Returns the updated list. */
export function addBoardFeed(
  settings: SettingsStore,
  input: { url: string; name?: string },
): JobBoardFeedConfig[] {
  const url = normalizeBoardFeedUrl(input.url);
  const name = input.name?.trim();
  const feeds = listBoardFeeds(settings).filter((f) => f.url !== url);
  feeds.push({ url, ...(name ? { name } : {}) });
  settings.setSetting(BOARD_FEEDS_SETTING, JSON.stringify(feeds));
  return feeds;
}

/** Remove a feed by URL. Returns whether one was removed. */
export function removeBoardFeed(settings: SettingsStore, rawUrl: string): boolean {
  // Parse only: a stored feed must stay removable even if its host is now refused on add.
  let url: string;
  try {
    url = new URL(rawUrl.trim()).toString();
  } catch {
    return false;
  }
  const feeds = listBoardFeeds(settings);
  const kept = feeds.filter((f) => f.url !== url);
  if (kept.length === feeds.length) return false;
  settings.setSetting(BOARD_FEEDS_SETTING, JSON.stringify(kept));
  return true;
}

/** One `JobBoardFeed` per stored feed, for a local scan. */
export function resolveBoardFeeds(
  settings: Pick<SettingsStore, "getSetting">,
  fetcher: Fetcher,
): PostingFeed[] {
  // A feed stored before a host joined the don't-scrape list is skipped, not read.
  return listBoardFeeds(settings)
    .filter((config) => !isUnscrapableHost(config.url))
    .map((config) => new JobBoardFeed(config, fetcher));
}

/**
 * Every posting feed a local scan reads: the user's own job-board feeds, the multi-company feeds of
 * their field-pack areas (`resolvePackFeeds`), and those packs' job boards (`resolvePackBoards`).
 */
export function resolveScanFeeds(
  settings: Pick<SettingsStore, "getSetting">,
  fetcher: Fetcher,
  opts: {
    packAreas: ReadonlySet<string>;
    hybrid: boolean;
    /** The profile's role keywords: a pack board's job URLs are picked by them. */
    roleKeywords?: readonly string[];
    descriptionCache?: DescriptionCache;
    env?: Record<string, string | undefined>;
  },
): PostingFeed[] {
  const usaJobs = usaJobsCredentials(opts.env);
  return [
    ...resolveBoardFeeds(settings, fetcher),
    ...resolvePackFeeds({
      packs: opts.packAreas,
      fetcher,
      hybrid: opts.hybrid,
      ...(usaJobs ? { usaJobs } : {}),
    }),
    ...resolvePackBoards({
      packs: opts.packAreas,
      roleKeywords: opts.roleKeywords ?? [],
      fetcher,
      ...(opts.descriptionCache ? { descriptionCache: opts.descriptionCache } : {}),
    }),
  ];
}
