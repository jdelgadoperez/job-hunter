import type { JobPosting } from "@app/domain/types";
import type { Fetcher } from "@app/net/fetcher";
import type { ZodType } from "zod";
import { makePostingId } from "../posting-id";
import { fetchFeed, formatIssuePath } from "./fetch-feed";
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

/** A feed's jobs validated one by one: the ones that parse, how many didn't, and the first problem. */
export type ValidatedJobs<Job> = { jobs: Job[]; dropped: number; firstProblem?: string };

/** Validate raw job entries one by one, so one malformed job is skipped instead of the board. */
export function validateJobs<Job>(
  schema: ZodType<Job>,
  raw: readonly unknown[],
): ValidatedJobs<Job> {
  const jobs: Job[] = [];
  let firstProblem: string | undefined;
  raw.forEach((entry, index) => {
    const parsed = schema.safeParse(entry);
    if (parsed.success) jobs.push(parsed.data);
    else firstProblem ??= formatIssuePath([index, ...(parsed.error.issues[0]?.path ?? [])]);
  });
  const dropped = raw.length - jobs.length;
  return firstProblem === undefined ? { jobs, dropped } : { jobs, dropped, firstProblem };
}

/**
 * Shared body for the JSON-feed ATS connectors (Greenhouse/Lever/Ashby/Recruitee): fetch + validate the feed,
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
    /** The feed's jobs, checked one by one with `validateJobs` (a skipped job makes the read partial). */
    jobs: (feed: Feed) => ValidatedJobs<Job>;
    map: (job: Job) => MappedJob;
  },
): Promise<ConnectorResult> {
  const result = await fetchFeed(fetcher, opts.url, opts.schema);
  if (!result.ok) return result;

  const fetchedAt = new Date();
  const { jobs, dropped, firstProblem } = opts.jobs(result.data);
  const where = firstProblem ? ` (first at ${firstProblem})` : "";
  // Nothing readable at all is a broken feed, not an empty board.
  if (jobs.length === 0 && dropped > 0) {
    return {
      ok: false,
      warning: `none of the ${dropped} job(s) in the response could be read${where}`,
    };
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
  if (dropped > 0)
    return { ok: true, postings, partial: `${dropped} job(s) couldn't be read${where}` };
  return { ok: true, postings };
}
