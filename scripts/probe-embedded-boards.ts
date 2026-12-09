import { readFileSync } from "node:fs";
import pLimit from "p-limit";
import { fetchCareersPage } from "../src/discovery/careers-page";
import { detectPhenomSite } from "../src/discovery/connectors/phenom";
import { resolvePageBoard } from "../src/discovery/embedded-board";
import { resolveAts } from "../src/discovery/resolve-ats";
import { airtableRowsToLeads, resolveShareUrl } from "../src/discovery/sources/airtable";
import { PlaywrightSharedViewReader } from "../src/discovery/sources/airtable-playwright";
import { isUnscrapableHost } from "../src/discovery/unscrapable";
import { HttpFetcher } from "../src/net/fetcher";

/**
 * Opt-in diagnostic (#240): for every careers page a scan would send to the browser fallback, make
 * the same plain GET discovery makes, and when the page redirects to or embeds exactly one connected
 * board, read that board with its connector. Reports how many leads leave the browser lane and how
 * many postings they bring.
 *
 *   npm run analyze:embedded-boards                         # leads from the stillhiring directory
 *   LEADS_FILE=leads.tsv npm run analyze:embedded-boards    # one "careersUrl<TAB>name" per line
 *   PROBE_LIMIT=50 npm run analyze:embedded-boards          # cap the count for a quick sample
 *
 * Network-bound (and, without LEADS_FILE, needs Chromium for the directory). Changes nothing.
 */

const CONCURRENCY = 6;
const TIMEOUT_MS = 15_000;

type Lead = { company: string; careersUrl: string };

async function readLeads(): Promise<Lead[]> {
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
  | { kind: "followed"; source: string; signal: string; postings: number }
  | { kind: "board-failed"; source: string; warning: string }
  | { kind: "phenom" }
  | { kind: "browser"; reason: string };

async function probe(lead: Lead, fetcher: HttpFetcher): Promise<Outcome> {
  const page = await fetchCareersPage(lead.careersUrl, fetcher);
  if (!page) return { kind: "browser", reason: "page did not load" };
  if (detectPhenomSite(page.html, page.finalUrl)) return { kind: "phenom" };
  const board = resolvePageBoard(page.finalUrl, page.html);
  if (!board) return { kind: "browser", reason: "no single connected board" };
  if (board.connector.source === "phenom") return { kind: "phenom" };
  const result = await board.connector.fetchPostings(board.boardToken, fetcher, {
    companyName: lead.company,
  });
  return result.ok
    ? {
        kind: "followed",
        source: board.connector.source,
        signal: board.signal,
        postings: result.postings.length,
      }
    : { kind: "board-failed", source: board.connector.source, warning: result.warning };
}

function bump(counts: Map<string, number>, key: string, by = 1): void {
  counts.set(key, (counts.get(key) ?? 0) + by);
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
  const run = pLimit(CONCURRENCY);
  let done = 0;
  const outcomes = await Promise.all(
    targets.map((lead) =>
      run(async () => {
        let outcome: Outcome;
        try {
          outcome = await probe(lead, fetcher);
        } catch (error) {
          outcome = { kind: "browser", reason: `error: ${String(error).slice(0, 60)}` };
        }
        done += 1;
        if (done % 25 === 0) console.log(`  …${done}/${targets.length}`);
        return { lead, outcome };
      }),
    ),
  );

  const followedBy = new Map<string, number>();
  const postingsBy = new Map<string, number>();
  const signals = new Map<string, number>();
  const failedBy = new Map<string, number>();
  const browserWhy = new Map<string, number>();
  let followed = 0;
  let withPostings = 0;
  let postings = 0;
  let phenom = 0;
  for (const { lead, outcome } of outcomes) {
    switch (outcome.kind) {
      case "followed":
        followed += 1;
        postings += outcome.postings;
        if (outcome.postings > 0) withPostings += 1;
        bump(followedBy, outcome.source);
        bump(postingsBy, outcome.source, outcome.postings);
        bump(signals, outcome.signal);
        break;
      case "board-failed":
        bump(failedBy, outcome.source);
        console.log(`  ! ${lead.company} (${outcome.source}): ${outcome.warning}`);
        break;
      case "phenom":
        phenom += 1;
        break;
      case "browser":
        bump(browserWhy, outcome.reason);
        break;
    }
  }

  const failed = [...failedBy.values()].reduce((a, b) => a + b, 0);
  console.log(`\nLeave the browser lane: ${followed + failed + phenom} of ${targets.length}`);
  console.log(`  followed to a connector: ${followed} (${withPostings} with open postings)`);
  console.log(`  postings they bring: ${postings}`);
  console.log(`  by signal: ${JSON.stringify(Object.fromEntries(signals))}`);
  for (const [source, count] of [...followedBy].sort((a, b) => b[1] - a[1])) {
    console.log(
      `    ${source.padEnd(16)} ${String(count).padStart(4)} leads ${postingsBy.get(source)} postings`,
    );
  }
  console.log(`  board fetch failed (a warning in a scan): ${failed}`);
  console.log(`  Phenom sites (already handled): ${phenom}`);
  console.log(`Stay on the browser fallback: ${JSON.stringify(Object.fromEntries(browserWhy))}`);
}

main().catch((error) => {
  console.error("Probe failed:", error);
  process.exitCode = 1;
});
