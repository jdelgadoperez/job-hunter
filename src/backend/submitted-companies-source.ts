import type { CompanyLead, LeadSource, LeadSourceResult } from "@app/discovery/sources/types";
import { errorMessage } from "@app/net/error-message";
import type { Sql } from "postgres";

const SOURCE = "submitted";

/** A `submitted_companies` row as the worker reads it (only the active ones). */
export type SubmittedCompanyRow = { careers_url: string; name: string };

/** Reads the active submitted companies. Injected so the source is unit-testable without Postgres. */
export type SubmittedCompaniesQuery = () => Promise<readonly SubmittedCompanyRow[]>;

/** The production query: active rows only (`paused` entries are kept but not crawled). */
export function submittedCompaniesQuery(sql: Sql): SubmittedCompaniesQuery {
  return () =>
    sql<SubmittedCompanyRow[]>`
      SELECT careers_url, name FROM submitted_companies WHERE status = 'active' ORDER BY added_at`;
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Companies an operator added through the private admin view (`submitted_companies`, admin-only by
 * RLS), as a hosted-worker `LeadSource`. Only the worker runs it — it needs the service-role
 * connection — so the leads flow through the same `resolve-ats` → connectors path as the directory
 * and land in the shared feed. The SSRF guard (in the fetcher) and the unscrapable-host skip (in
 * `discover`) apply to these URLs like any other lead. Degrades to a `Warning`, never throws.
 */
export class SubmittedCompaniesSource implements LeadSource {
  readonly name = SOURCE;

  constructor(private readonly query: SubmittedCompaniesQuery) {}

  async fetch(): Promise<LeadSourceResult> {
    let rows: readonly SubmittedCompanyRow[];
    try {
      rows = await this.query();
    } catch (error) {
      return {
        leads: [],
        warnings: [
          { source: SOURCE, message: `could not read submitted companies: ${errorMessage(error)}` },
        ],
      };
    }
    const leads: CompanyLead[] = [];
    const warnings: LeadSourceResult["warnings"] = [];
    for (const row of rows) {
      const careersUrl = row.careers_url.trim();
      if (!isHttpUrl(careersUrl)) {
        warnings.push({ source: SOURCE, message: `skipped invalid careers URL "${careersUrl}"` });
        continue;
      }
      leads.push({ company: row.name.trim() || careersUrl, careersUrl, categories: [] });
    }
    return { leads, warnings };
  }
}
