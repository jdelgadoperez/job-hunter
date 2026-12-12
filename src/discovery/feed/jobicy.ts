import { fetchFeed } from "@app/discovery/connectors/fetch-feed";
import { plainText } from "@app/domain/plain-text";
import type { JobPosting, Warning } from "@app/domain/types";
import type { Fetcher } from "@app/net/fetcher";
import { z } from "zod";
import { makePostingId } from "../posting-id";
import type { PostingFeed, PostingFeedResult } from "./posting-feed";

const API = "https://jobicy.com/api/jobs";
/** Jobicy's largest page. */
const PAGE_SIZE = 100;
/** Pages read per query, so one broad field can't flood a scan (Jobicy keeps 7 days of jobs). */
export const JOBICY_MAX_PAGES = 5;

/** A Jobicy query: industry slugs or keyword tags (each list is OR'd by Jobicy). */
export type JobicyQuery = { industry?: string[]; tag?: string[] };

const JobicyJob = z
  .object({
    id: z.union([z.number(), z.string()]),
    url: z.string(),
    jobTitle: z.string(),
    companyName: z.string(),
    jobGeo: z.string().nullish(),
    jobDescription: z.string().nullish(),
    jobExcerpt: z.string().nullish(),
    pubDate: z.string().nullish(),
  })
  .passthrough();
const JobicyPage = z
  .object({
    jobs: z.array(JobicyJob).default([]),
    nextCursor: z.string().nullish(),
    hasMore: z.boolean().nullish(),
  })
  .passthrough();

function queryUrl(query: JobicyQuery, cursor?: string): string {
  const params = new URLSearchParams({ count: String(PAGE_SIZE) });
  if (query.industry?.length) params.set("industry", query.industry.join(","));
  if (query.tag?.length) params.set("tag", query.tag.join(","));
  if (cursor) params.set("cursor", cursor);
  return `${API}?${params.toString()}`;
}

/**
 * Remote jobs from Jobicy's public API (free, no key) for one field pack's query. Every Jobicy job
 * is remote; `jobGeo` says where it can be done from. Postings link to the job on Jobicy, which is
 * the attribution Jobicy's terms ask for. Degrades to a `Warning`, never throws.
 */
export class JobicyFeed implements PostingFeed {
  constructor(
    readonly source: string,
    private readonly query: JobicyQuery,
    private readonly fetcher: Fetcher,
    private readonly maxPages = JOBICY_MAX_PAGES,
  ) {}

  async fetch(): Promise<PostingFeedResult> {
    const postings: JobPosting[] = [];
    const warnings: Warning[] = [];
    const fetchedAt = new Date();
    let cursor: string | undefined;
    for (let page = 0; page < this.maxPages; page += 1) {
      const result = await fetchFeed(this.fetcher, queryUrl(this.query, cursor), JobicyPage);
      if (!result.ok) {
        warnings.push({ source: this.source, message: `Jobicy: ${result.warning}` });
        break;
      }
      for (const job of result.data.jobs) {
        const posted = job.pubDate ? new Date(job.pubDate) : undefined;
        postings.push({
          id: makePostingId({ company: job.companyName, title: job.jobTitle, url: job.url }),
          company: job.companyName,
          title: job.jobTitle,
          url: job.url,
          source: this.source,
          description: plainText(job.jobDescription ?? job.jobExcerpt ?? ""),
          ...(job.jobGeo ? { location: job.jobGeo } : {}),
          remote: true,
          ...(posted && !Number.isNaN(posted.getTime()) ? { postedAt: posted } : {}),
          fetchedAt,
        });
      }
      cursor = result.data.nextCursor ?? undefined;
      if (!cursor || result.data.hasMore === false) break;
    }
    return { postings, warnings };
  }
}
