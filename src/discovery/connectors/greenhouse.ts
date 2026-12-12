import { toDate } from "@app/domain/dates";
import type { Fetcher } from "@app/net/fetcher";
import { fetchAtsPostings, validateJobs } from "./ats-feed";
import { GreenhouseFeed, GreenhouseJob } from "./schemas";
import type { AtsConnector, ConnectorResult } from "./types";

export class GreenhouseConnector implements AtsConnector {
  readonly source = "greenhouse";

  fetchPostings(boardToken: string, fetcher: Fetcher): Promise<ConnectorResult> {
    return fetchAtsPostings(fetcher, {
      source: this.source,
      boardToken,
      url: `https://boards-api.greenhouse.io/v1/boards/${boardToken}/jobs?content=true`,
      schema: GreenhouseFeed,
      jobs: (feed) => validateJobs(GreenhouseJob, feed.jobs),
      map: (job) => ({
        title: job.title,
        url: job.absolute_url,
        description: job.content ?? "",
        location: job.location?.name ?? undefined,
        // `first_published` is when the job went live; `updated_at` moves on every edit, so it
        // isn't a posting date.
        postedAt: toDate(job.first_published),
      }),
    });
  }
}
