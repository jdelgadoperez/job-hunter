import {
  type Credential,
  describeRequirement,
  extractLicenseRequirement,
  type LicenseRequirement,
  type LicenseStatus,
  licenseStatus,
} from "@app/domain/licenses";
import type { JobPosting } from "@app/domain/types";

/** A posting's license requirement and whether the user's credentials cover it. */
export type LicenseCheck = {
  requirement: LicenseRequirement;
  status: LicenseStatus;
  /** e.g. "a license in California or Oregon". */
  description: string;
};

/** The license check for a posting (title + description), or undefined when it states none. */
export function checkLicense(
  posting: Pick<JobPosting, "title" | "description">,
  credentials: Credential[],
): LicenseCheck | undefined {
  const requirement = extractLicenseRequirement(`${posting.title}\n${posting.description}`);
  if (!requirement) return undefined;
  return {
    requirement,
    status: licenseStatus(requirement, credentials),
    description: describeRequirement(requirement),
  };
}

/**
 * Add a `license` check to each match, and drop the ones the user isn't licensed for when
 * `hideUnlicensed` is set. A posting is only dropped when the user listed credentials and none
 * covers a jurisdiction the posting names: never on a guess.
 */
export function withLicenseChecks<T extends { posting: Pick<JobPosting, "title" | "description"> }>(
  items: T[],
  credentials: Credential[],
  hideUnlicensed = false,
): (T & { license?: LicenseCheck })[] {
  const checked = items.map((item) => {
    const license = checkLicense(item.posting, credentials);
    return license ? { ...item, license } : item;
  });
  return hideUnlicensed
    ? checked.filter((item) => (item as { license?: LicenseCheck }).license?.status !== "unmet")
    : checked;
}
