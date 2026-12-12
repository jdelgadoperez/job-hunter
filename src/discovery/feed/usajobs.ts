import { fetchFeed } from "@app/discovery/connectors/fetch-feed";
import type { JobPosting } from "@app/domain/types";
import { isRemote } from "@app/matching/remote-filter";
import type { Fetcher } from "@app/net/fetcher";
import { z } from "zod";
import { makePostingId } from "../posting-id";
import type { PostingFeed, PostingFeedResult } from "./posting-feed";

const API = "https://data.usajobs.gov/api/search";
/** USAJobs' largest page. */
const PAGE_SIZE = 500;
/** Pages read per field, so a broad series (IT, nursing) can't flood a scan. */
export const USAJOBS_MAX_PAGES = 4;

/** Credentials USAJobs requires: an API key and the email it was issued to (sent as User-Agent). */
export type UsaJobsCredentials = { apiKey: string; email: string };

const Descriptor = z
  .object({
    PositionTitle: z.string(),
    PositionURI: z.string(),
    OrganizationName: z.string().nullish(),
    DepartmentName: z.string().nullish(),
    PositionLocationDisplay: z.string().nullish(),
    PublicationStartDate: z.string().nullish(),
    QualificationSummary: z.string().nullish(),
    UserArea: z
      .object({
        Details: z
          .object({
            JobSummary: z.string().nullish(),
            RemoteIndicator: z.boolean().nullish(),
          })
          .passthrough()
          .nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();
const SearchResponse = z
  .object({
    SearchResult: z
      .object({
        SearchResultItems: z
          .array(z.object({ MatchedObjectDescriptor: Descriptor }).passthrough())
          .default([]),
        SearchResultCountAll: z.coerce.number().nullish(),
      })
      .passthrough(),
  })
  .passthrough();

/**
 * Open US federal job announcements from the USAJobs search API, for one field pack's occupational
 * series (OPM codes, e.g. 0704 Animal Health Technician). Needs the user's own free API key and the
 * email it was issued to; without them no feed is built (see `resolvePackFeeds`). Degrades to a
 * `Warning`, never throws.
 */
export class UsaJobsFeed implements PostingFeed {
  constructor(
    readonly source: string,
    private readonly series: string[],
    private readonly credentials: UsaJobsCredentials,
    private readonly fetcher: Fetcher,
    private readonly maxPages = USAJOBS_MAX_PAGES,
  ) {}

  async fetch(): Promise<PostingFeedResult> {
    const postings: JobPosting[] = [];
    for (let page = 1; page <= this.maxPages; page += 1) {
      const params = new URLSearchParams({
        JobCategoryCode: this.series.join(";"),
        ResultsPerPage: String(PAGE_SIZE),
        Page: String(page),
      });
      // USAJobs also documents a `Host` header; the fetcher sets it from the URL.
      const result = await fetchFeed(this.fetcher, `${API}?${params.toString()}`, SearchResponse, {
        headers: {
          "User-Agent": this.credentials.email,
          "Authorization-Key": this.credentials.apiKey,
        },
      });
      if (!result.ok) {
        return {
          postings,
          warnings: [{ source: this.source, message: `USAJobs: ${result.warning}` }],
        };
      }
      const { SearchResultItems: items, SearchResultCountAll: total } = result.data.SearchResult;
      postings.push(...items.map(({ MatchedObjectDescriptor: job }) => this.toPosting(job)));
      if (items.length < PAGE_SIZE || (total ?? 0) <= page * PAGE_SIZE) break;
    }
    return { postings, warnings: [] };
  }

  private toPosting(job: z.infer<typeof Descriptor>): JobPosting {
    const company = job.OrganizationName || job.DepartmentName || "US federal government";
    const location = job.PositionLocationDisplay ?? undefined;
    const posted = job.PublicationStartDate ? new Date(job.PublicationStartDate) : undefined;
    const remote =
      job.UserArea?.Details?.RemoteIndicator === true ||
      (location !== undefined && isRemote(location));
    return {
      id: makePostingId({ source: this.source, title: job.PositionTitle, url: job.PositionURI }),
      company,
      title: job.PositionTitle,
      url: job.PositionURI,
      source: this.source,
      description: [job.UserArea?.Details?.JobSummary, job.QualificationSummary]
        .filter(Boolean)
        .join("\n\n"),
      ...(location ? { location } : {}),
      remote,
      ...(posted && !Number.isNaN(posted.getTime()) ? { postedAt: posted } : {}),
      fetchedAt: new Date(),
    };
  }
}
