import { readFileSync } from "node:fs";
import pLimit from "p-limit";
import { fetchCareersPage } from "../src/discovery/careers-page";
import { detectPhenomSite } from "../src/discovery/connectors/phenom";
import { SitemapJobsConnector } from "../src/discovery/connectors/sitemap-jobs";
import { MemoryDescriptionCache } from "../src/discovery/description-cache";
import { resolvePageBoard } from "../src/discovery/embedded-board";
import { PoliteSites } from "../src/discovery/polite-site";
import { resolveAts } from "../src/discovery/resolve-ats";
import { airtableRowsToLeads, resolveShareUrl } from "../src/discovery/sources/airtable";
import { PlaywrightSharedViewReader } from "../src/discovery/sources/airtable-playwright";
import { isUnscrapableHost } from "../src/discovery/unscrapable";
import { HttpFetcher } from "../src/net/fetcher";

/**
 * Opt-in diagnostic and smoke test (#218) for the sitemap + JobPosting reader. For every careers page
 * that no connector, embedded board or Phenom probe claims (the leads a scan would otherwise render),
 * run the reader exactly as a scan does, politely (robots.txt first, spaced requests), and report how
 * many companies it brings postings for.
 *
 *   npm run analyze:sitemap-jobs                             # leads from the stillhiring directory
 *   LEADS_FILE=leads.tsv npm run analyze:sitemap-jobs        # one "careersUrl<TAB>name" per line
 *   SITE=https://example.com/careers npm run analyze:sitemap-jobs   # one site, with its postings
 *   PROBE_LIMIT=50 npm run analyze:sitemap-jobs              # cap the count for a quick sample
 *
 * Network-bound (and, without LEADS_FILE or SITE, needs Chromium for the directory). Changes nothing.
 */

const CONCURRENCY = 6;
const TIMEOUT_MS = 15_000;

type Lead = { company: string; careersUrl: string };

async function readLeads(): Promise<Lead[]> {
  if (process.env.SITE) return [{ company: process.env.SITE, careersUrl: process.env.SITE }];
  const file = process.env.LEADS_FILE;
  if (file) {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => {
        const [careersUrl = "", company = ""] = line.split("\t");
        return { careersUrl: careersUrl.trim(), company: company.trim() || careersUrl.trim() };
      });
  }
  const raw = await new PlaywrightSharedViewReader().read(resolveShareUrl());
  return airtableRowsToLeads(raw).leads;
}

type Outcome =
  | { kind: "read"; postings: number; titles: string[]; note?: string }
  | { kind: "failed"; warning: string }
  | { kind: "claimed" }
  | { kind: "no-page" };

async function probe(
  lead: Lead,
  fetcher: HttpFetcher,
  reader: SitemapJobsConnector,
  sites: PoliteSites,
): Promise<Outcome> {
  const careersUrl = new URL(lead.careersUrl);
  const site = sites.at(careersUrl);
  const refusal = await site.pageRefusal(careersUrl);
  if (refusal) return { kind: "failed", warning: refusal.reason };
  const page = await fetchCareersPage(lead.careersUrl, site.spaced());
  if (!page) return { kind: "no-page" };
  if (detectPhenomSite(page.html, page.finalUrl) || resolvePageBoard(page.finalUrl, page.html)) {
    return { kind: "claimed" };
  }
  const result = await reader.fetchPostings(page, fetcher, {
    companyName: lead.company,
    sites,
    descriptionCache: new MemoryDescriptionCache(),
  });
  if (!result.ok) return { kind: "failed", warning: result.warning };
  return {
    kind: "read",
    postings: result.postings.length,
    titles: result.postings.slice(0, 3).map((p) => `${p.title} | ${p.location ?? "?"} | ${p.url}`),
    ...(result.partial ? { note: result.partial } : {}),
  };
}

function bump(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

async function main(): Promise<void> {
  const all = await readLeads();
  const fallback = all.filter(
    (lead) => !resolveAts(lead.careersUrl) && !isUnscrapableHost(lead.careersUrl),
  );
  const limit = process.env.PROBE_LIMIT ? Number.parseInt(process.env.PROBE_LIMIT, 10) : undefined;
  const targets = limit !== undefined ? fallback.slice(0, limit) : fallback;
  console.log(`${all.length} leads, ${fallback.length} on the browser fallback today.`);
  console.log(`Probing ${targets.length}…\n`);

  const fetcher = new HttpFetcher(TIMEOUT_MS);
  const reader = new SitemapJobsConnector();
  const sites = new PoliteSites(fetcher);
  const run = pLimit(CONCURRENCY);
  let done = 0;
  const outcomes = await Promise.all(
    targets.map((lead) =>
      run(async () => {
        let outcome: Outcome;
        try {
          outcome = await probe(lead, fetcher, reader, sites);
        } catch (error) {
          outcome = { kind: "failed", warning: `threw: ${String(error).slice(0, 80)}` };
        }
        done += 1;
        if (done % 25 === 0) console.log(`  …${done}/${targets.length}`);
        return { lead, outcome };
      }),
    ),
  );

  let withPostings = 0;
  let postings = 0;
  const notes = new Map<string, number>();
  const failures = new Map<string, number>();
  const other = new Map<string, number>();
  for (const { lead, outcome } of outcomes) {
    if (outcome.kind === "read") {
      if (outcome.postings > 0) {
        withPostings += 1;
        postings += outcome.postings;
        console.log(
          `  + ${lead.company}: ${outcome.postings}${outcome.note ? ` (${outcome.note})` : ""}`,
        );
        for (const title of outcome.titles) console.log(`      ${title}`);
      }
      bump(
        notes,
        outcome.note?.replace(/\d+/g, "N") ?? (outcome.postings > 0 ? "ok" : "nothing found"),
      );
    } else if (outcome.kind === "failed") {
      bump(failures, outcome.warning.replace(/\d{3}/g, "NNN"));
    } else {
      bump(other, outcome.kind);
    }
  }
  console.log(
    `\nCompanies with postings through sitemap + JobPosting: ${withPostings} of ${targets.length}`,
  );
  console.log(`  postings: ${postings}`);
  console.log(`  read outcomes: ${JSON.stringify(Object.fromEntries(notes))}`);
  console.log(`  not read: ${JSON.stringify(Object.fromEntries(failures))}`);
  console.log(`  skipped: ${JSON.stringify(Object.fromEntries(other))}`);
}

main().catch((error) => {
  console.error("Probe failed:", error);
  process.exitCode = 1;
});
