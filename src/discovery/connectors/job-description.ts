import { descriptionText } from "@app/domain/plain-text";
import type { JobPosting } from "@app/domain/types";

type JobSummary = { title: string; location?: string };

/** What stands in for a job's description when its text couldn't be read: title and location. */
export function standInDescription(job: JobSummary): string {
  return job.location ? `${job.title} — ${job.location}` : job.title;
}

/**
 * The description fields of a posting whose text takes a request of its own. Without that text (the
 * request failed, or its answer had none) the posting is still listed, with a stand-in and
 * `descriptionUnread` set, so the scan can count it and keep any description it already stored.
 */
export function jobDescription(
  text: string | undefined,
  job: JobSummary,
): Pick<JobPosting, "description" | "descriptionUnread"> {
  // Markup around nothing (`<p>&nbsp;</p>`) is no text either.
  return text && descriptionText(text)
    ? { description: text }
    : { description: standInDescription(job), descriptionUnread: true };
}
