import type { Fetcher } from "@app/net/fetcher";
import { fetchAtsPostings } from "./ats-feed";
import { AshbyFeed, AshbyJob } from "./schemas";
import type { AtsConnector, ConnectorResult } from "./types";

/**
 * Ashby's `isRemote` is true for BOTH Remote and Hybrid location types, so it can't be trusted to
 * mean "fully remote". `workplaceType` ("Remote" | "Hybrid" | "OnSite") is authoritative when
 * present — a Hybrid role is NOT remote. Fall back to `isRemote` only when workplaceType is absent.
 */
export function ashbyRemote(
  workplaceType: string | null | undefined,
  isRemote: boolean | null | undefined,
): boolean | undefined {
  if (workplaceType != null) return workplaceType === "Remote";
  return isRemote ?? undefined;
}

/** The feed's jobs that parse, and how many didn't (a missing title/URL, a mistyped field). */
function validJobs(feed: AshbyFeed): { jobs: AshbyJob[]; dropped: number } {
  const jobs = feed.jobs.flatMap((job) => {
    const parsed = AshbyJob.safeParse(job);
    return parsed.success ? [parsed.data] : [];
  });
  return { jobs, dropped: feed.jobs.length - jobs.length };
}

export class AshbyConnector implements AtsConnector {
  readonly source = "ashby";

  async fetchPostings(boardToken: string, fetcher: Fetcher): Promise<ConnectorResult> {
    let dropped = 0;
    const result = await fetchAtsPostings(fetcher, {
      source: this.source,
      boardToken,
      url: `https://api.ashbyhq.com/posting-api/job-board/${boardToken}`,
      schema: AshbyFeed,
      jobs: (feed) => {
        const valid = validJobs(feed);
        dropped = valid.dropped;
        return valid.jobs;
      },
      map: (job) => ({
        title: job.title,
        url: job.jobUrl,
        description: job.descriptionPlain ?? "",
        location: job.location ?? undefined,
        remote: ashbyRemote(job.workplaceType, job.isRemote),
      }),
    });
    // A job skipped as unreadable may still be open, so the list isn't a full one.
    if (result.ok && dropped > 0) {
      return { ...result, partial: `${dropped} job(s) couldn't be read` };
    }
    return result;
  }
}
