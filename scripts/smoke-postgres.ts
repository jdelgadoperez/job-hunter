/**
 * Opt-in, manual smoke test for the live PostgresScanStore. NOT part of `npm test`.
 *
 *   DATABASE_URL="postgres://...service-role-conn..." npm run smoke:postgres
 *
 * Runs a tiny real sourcing cycle against a Postgres database that has the migrations applied
 * (supabase/migrations/, via `supabase db push`): startScan → savePosting → savePostings (batch) → finishScan →
 * listLivePostingsNotSeen → markPostingExpired, then the description cache, source counts, posting
 * re-key and pruning (these last ones are asserted, not just printed). Use a THROWAWAY
 * project/database: it writes, expires, re-keys and deletes postings. The scan is recorded as
 * incremental and pruning uses the worker's 30-day default, so a run against a real database by
 * mistake doesn't skew full-scan baselines or delete more than the worker would. Requires the
 * `DATABASE_URL` to be a service-role connection (writes bypass RLS).
 */
import assert from "node:assert/strict";
import postgres from "postgres";
import { PostgresScanStore } from "../src/backend/postgres-scan-store";
import { descriptionFingerprint } from "../src/discovery/description-cache";
import { makePostingId } from "../src/discovery/posting-id";
import type { JobPosting } from "../src/domain/types";

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("Set DATABASE_URL to a Postgres service-role connection string first.");
    process.exitCode = 1;
    return;
  }

  const sql = postgres(url);
  const store = new PostgresScanStore(sql);
  try {
    const scanId = await store.startScan("incremental");
    console.log(`startScan → scan #${scanId}`);

    const probe: JobPosting = {
      id: `smoke:${scanId}`,
      company: "smoke-co",
      title: "Smoke Test Engineer",
      url: "https://example.test/smoke",
      source: "smoke",
      description: "A throwaway posting written by smoke:postgres.",
      location: "Remote",
      fetchedAt: new Date(),
    };
    await store.savePosting(probe, scanId);
    console.log(`savePosting → wrote ${probe.id}`);

    // Exercise the bulk path the worker actually uses (multi-row INSERT … ON CONFLICT).
    const batch: JobPosting[] = [1, 2].map((n) => ({
      id: `smoke:${scanId}:batch:${n}`,
      company: "smoke-co",
      title: `Batch Smoke Engineer ${n}`,
      url: `https://example.test/smoke/batch/${n}`,
      source: "smoke",
      description: "A throwaway batched posting written by smoke:postgres.",
      fetchedAt: new Date(),
    }));
    await store.savePostings(batch, scanId);
    console.log(`savePostings → wrote ${batch.length} posting(s) in one batch`);

    const descriptions = await store.getPostingDescriptions(batch.map((p) => p.id));
    console.log(`getPostingDescriptions → read ${descriptions.size} description(s)`);

    // Two companies so the batched (multi-row) company upsert is exercised, not just one row.
    const companies = [
      { careersUrl: "https://example.test/smoke", name: "smoke-co" },
      { careersUrl: "https://example.test/smoke-2", name: "smoke-co-2" },
    ];
    const diff = await store.recordDirectory(scanId, companies);
    console.log(
      `recordDirectory → +${diff.newCompanies.length} / -${diff.removedCompanies.length}`,
    );

    await store.finishScan(scanId, {
      postingsSeen: 1 + batch.length,
      companiesSeen: companies.length,
      sourceCounts: { smoke: 1 + batch.length },
      ...diff,
    });
    const [counts] = await store.recentSourceCounts("incremental", 1);
    assert.deepEqual(counts, { smoke: 1 + batch.length });
    console.log("finishScan → ok, source counts read back");

    // A *later* scan id means the probe was "not seen this scan" → eligible for the liveness sweep.
    const notSeen = await store.listLivePostingsNotSeen(scanId + 1);
    console.log(`listLivePostingsNotSeen(${scanId + 1}) → ${notSeen.length} posting(s)`);

    const expired = await store.markPostingExpired(probe.id);
    console.log(`markPostingExpired(${probe.id}) → ${expired}`);

    // The scanner treats a cache error as a miss, so a broken lookup is silent in production. The
    // URLs hold the characters an array parameter has to escape.
    const cached = ["plain", 'a,b "c" {d}'].map((slug) => ({
      url: `https://example.test/smoke/${scanId}/${slug}`,
      fingerprint: descriptionFingerprint({ title: "Smoke Test Engineer", location: slug }),
      description: `A cached description for ${slug}.`,
      fetchedAt: new Date(),
    }));
    await store.putDescriptions(cached);
    const found = await store.getDescriptions([
      ...cached.map((entry) => entry.url),
      "https://example.test/smoke/not-cached",
    ]);
    assert.deepEqual(found, new Map(cached.map(({ url: key, ...entry }) => [key, entry])));
    console.log(`getDescriptions → ${found.size} of ${cached.length} cached description(s)`);

    // Two rows of one job under old-style ids: one takes the current id, the other is expired.
    const job = {
      company: "smoke-co",
      title: "Re-key Smoke Engineer",
      url: `https://example.test/smoke/rekey/${scanId}`,
      source: "smoke",
      description: "A throwaway posting written by smoke:postgres.",
      fetchedAt: new Date(),
    };
    const oldIds = [`smoke:${scanId}:old:1`, `smoke:${scanId}:old:2`];
    await store.savePostings(
      oldIds.map((id) => ({ ...job, id })),
      scanId,
    );
    const rekeyed = await store.rekeyPostings();
    const live = (await store.listLivePostingsNotSeen(scanId + 1)).filter((p) => p.url === job.url);
    assert.deepEqual(
      live.map((p) => p.id),
      [makePostingId(job)],
    );
    console.log(`rekeyPostings → moved ${rekeyed.renamed}, expired ${rekeyed.duplicates}`);

    await sql`
      UPDATE postings SET expired_at = now() - interval '31 days'
      WHERE url = ${job.url} AND expired_at IS NOT NULL`;
    const pruned = await store.pruneExpiredPostings(30);
    assert.ok(pruned >= 1, "expected the expired duplicate to be pruned");
    console.log(`pruneExpiredPostings(30) → ${pruned}`);

    console.log("\nSmoke test passed.");
  } finally {
    await sql.end();
  }
}

main().catch((error) => {
  console.error("Smoke test failed:", error);
  process.exitCode = 1;
});
