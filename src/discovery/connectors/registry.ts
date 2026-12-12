import { AshbyConnector } from "./ashby";
import { BambooHrConnector } from "./bamboohr";
import { BreezyConnector } from "./breezy";
import { GreenhouseConnector } from "./greenhouse";
import { LeverConnector } from "./lever";
import { PhenomConnector } from "./phenom";
import { RecruiteeConnector } from "./recruitee";
import { RipplingConnector } from "./rippling";
import { SmartRecruitersConnector } from "./smartrecruiters";
import type { AtsConnector } from "./types";
import { UkgConnector } from "./ukg";
import { WorkableConnector } from "./workable";
import { WorkdayConnector } from "./workday";

// Connectors are stateless, so a single shared instance each is enough — used by both URL
// resolution (resolve-ats, by host) and liveness re-checks (fetch-liveness, by source), which
// previously kept separate registries that had to be updated in lockstep.
export const greenhouseConnector = new GreenhouseConnector();
export const leverConnector = new LeverConnector();
export const ashbyConnector = new AshbyConnector();
export const workdayConnector = new WorkdayConnector();
export const ripplingConnector = new RipplingConnector();
export const recruiteeConnector = new RecruiteeConnector();
export const smartRecruitersConnector = new SmartRecruitersConnector();
export const bambooHrConnector = new BambooHrConnector();
export const ukgConnector = new UkgConnector();
export const breezyConnector = new BreezyConnector();
export const workableConnector = new WorkableConnector();
export const phenomConnector = new PhenomConnector();

/**
 * ATS connectors keyed by their `source`, for liveness re-checks that re-fetch a board feed.
 * Workday, UKG and Phenom are intentionally absent: each takes a full careers URL (not a re-derivable
 * board token), so its postings fall to the generic HTTP liveness re-check of the job URL instead
 * (a closed Phenom job page answers 410). Every
 * other connector's board token is re-derivable (it's stamped as each posting's `company`), so a
 * re-check can re-fetch the board.
 */
export const connectorBySource: Record<string, AtsConnector> = Object.fromEntries(
  [
    greenhouseConnector,
    leverConnector,
    ashbyConnector,
    ripplingConnector,
    recruiteeConnector,
    smartRecruitersConnector,
    bambooHrConnector,
    breezyConnector,
    workableConnector,
  ].map((connector) => [connector.source, connector]),
);

/** The `source` of every ATS connector, re-checkable or not: a posting with one of these came from
 *  reading a company's own board, so a complete read of that board can show it's no longer listed. */
export const boardSources: ReadonlySet<string> = new Set(
  [
    greenhouseConnector,
    leverConnector,
    ashbyConnector,
    workdayConnector,
    ripplingConnector,
    recruiteeConnector,
    smartRecruitersConnector,
    bambooHrConnector,
    ukgConnector,
    breezyConnector,
    workableConnector,
    phenomConnector,
  ].map((connector) => connector.source),
);
