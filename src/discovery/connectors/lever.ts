import { toDate } from "@app/domain/dates";
import type { Fetcher } from "@app/net/fetcher";
import { fetchAtsPostings, validateJobs } from "./ats-feed";
import { LeverFeed, LeverPosting } from "./schemas";
import type { AtsConnector, ConnectorResult } from "./types";

/**
 * Lever's workplaceType as a remote flag: "remote" is remote, "on-site" and "hybrid" aren't, and
 * anything else (absent, "unspecified") is unknown, so a "Remote" location string still counts.
 */
function leverRemote(workplaceType: string | null | undefined): boolean | undefined {
  switch (workplaceType?.toLowerCase()) {
    case "remote":
      return true;
    case "on-site":
    case "onsite":
    case "office":
    case "hybrid":
      return false;
    default:
      return undefined;
  }
}

export class LeverConnector implements AtsConnector {
  readonly source = "lever";

  fetchPostings(boardToken: string, fetcher: Fetcher): Promise<ConnectorResult> {
    return fetchAtsPostings(fetcher, {
      source: this.source,
      boardToken,
      url: `https://api.lever.co/v0/postings/${boardToken}?mode=json`,
      schema: LeverFeed,
      jobs: (feed) => validateJobs(LeverPosting, feed),
      map: (posting) => ({
        title: posting.text,
        url: posting.hostedUrl,
        description: posting.descriptionPlain ?? "",
        location: posting.categories?.location ?? undefined,
        remote: leverRemote(posting.workplaceType),
        postedAt: toDate(posting.createdAt),
      }),
    });
  }
}
