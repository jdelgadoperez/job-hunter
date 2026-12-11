import type { JobPosting } from "@app/domain/types";
import type { Fetcher } from "@app/net/fetcher";
import type { ZodType } from "zod";
import { makePostingId } from "../posting-id";
import { fetchFeed } from "./fetch-feed";
import type { ConnectorResult } from "./types";

/** The connector-specific fields extracted from one raw job entry. */
type MappedJob = {
  title: string;
  url: string;
  description: string;
  location?: string;
  remote?: boolean;
  postedAt?: Date;
};

/** A feed's jobs validated one by one: the ones that parse, and how many didn't. */
export type ValidatedJobs<Job> = { jobs: Job[]; dropped: number };

/** Validate raw job entries one by one, so one malformed job is skipped instead of the board. */
export function validateJobs<Job>(
  schema: ZodType<Job>,
  raw: readonly unknown[],
): ValidatedJobs<Job> {
  const jobs = raw.flatMap((entry) => {
    const parsed = schema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  return { jobs, dropped: raw.length - jobs.length };
}

/** A date string or epoch-ms number as a Date, or undefined when absent or unreadable. */
export function toDate(value: string | number | null | undefined): Date | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * Shared body for the JSON-feed ATS connectors (Greenhouse/Lever/Ashby): fetch + validate the feed,
 * then map each job to a normalized `JobPosting`, stamping a single `fetchedAt` and a stable id.
 * Each connector supplies only what differs — the URL, the schema, how to reach the jobs array, and
 * the per-field mapping — so the "fetch → normalize" shape lives in one place.
 */
export async function fetchAtsPostings<Feed, Job>(
  fetcher: Fetcher,
  opts: {
    source: string;
    boardToken: string;
    url: string;
    schema: ZodType<Feed>;
    /** The feed's jobs; return `validateJobs(…)` to skip malformed ones (the read is then partial). */
    jobs: (feed: Feed) => Job[] | ValidatedJobs<Job>;
    map: (job: Job) => MappedJob;
  },
): Promise<ConnectorResult> {
  const result = await fetchFeed(fetcher, opts.url, opts.schema);
  if (!result.ok) return result;

  const fetchedAt = new Date();
  const listed = opts.jobs(result.data);
  const { jobs, dropped } = Array.isArray(listed) ? { jobs: listed, dropped: 0 } : listed;
  // Nothing readable at all is a broken feed, not an empty board.
  if (jobs.length === 0 && dropped > 0) {
    return { ok: false, warning: `none of the ${dropped} job(s) in the response could be read` };
  }
  const postings: JobPosting[] = jobs.map((job) => {
    const mapped = opts.map(job);
    return {
      id: makePostingId({ company: opts.boardToken, title: mapped.title, url: mapped.url }),
      company: opts.boardToken,
      title: mapped.title,
      url: mapped.url,
      source: opts.source,
      description: mapped.description,
      ...(mapped.location !== undefined ? { location: mapped.location } : {}),
      ...(mapped.remote !== undefined ? { remote: mapped.remote } : {}),
      ...(mapped.postedAt !== undefined ? { postedAt: mapped.postedAt } : {}),
      fetchedAt,
    } satisfies JobPosting;
  });
  // A skipped job may still be open, so the list isn't a full one.
  if (dropped > 0) return { ok: true, postings, partial: `${dropped} job(s) couldn't be read` };
  return { ok: true, postings };
}
