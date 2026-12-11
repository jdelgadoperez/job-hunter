import { MemoryDescriptionCache } from "../src/discovery/description-cache";
import { PACK_BOARDS, PackBoardFeed } from "../src/discovery/feed/pack-boards";
import { HttpFetcher } from "../src/net/fetcher";

/**
 * Opt-in smoke test (#218 C) for field packs' job boards: read each listed board once, politely
 * (robots.txt first, spaced requests, the board's page cap), with the role keywords given, and print
 * what it found. Run it twice to see the second scan reuse the cache (it's in memory, per run).
 *
 *   ROLES="registered nurse,physician assistant" npm run analyze:pack-boards
 *   ROLES="registered nurse" PACK=healthcare npm run analyze:pack-boards
 *
 * Network-bound. Changes nothing.
 */

async function main(): Promise<void> {
  const roles = (process.env.ROLES ?? "")
    .split(",")
    .map((role) => role.trim())
    .filter(Boolean);
  if (roles.length === 0) throw new Error('set ROLES, e.g. ROLES="registered nurse"');
  const fetcher = new HttpFetcher();
  const cache = new MemoryDescriptionCache();
  for (const [packId, boards] of Object.entries(PACK_BOARDS.packs)) {
    if (process.env.PACK && process.env.PACK !== packId) continue;
    for (const board of boards) {
      const started = Date.now();
      const feed = new PackBoardFeed(board, packId, roles, fetcher, cache);
      const { postings, warnings } = await feed.fetch();
      const seconds = Math.round((Date.now() - started) / 1000);
      console.log(`\n${board.name} (${packId}): ${postings.length} postings in ${seconds}s`);
      for (const warning of warnings) console.log(`  ! ${warning.message}`);
      for (const p of postings.slice(0, 15)) {
        console.log(`  - ${p.title} | ${p.company} | ${p.location ?? "?"} | ${p.url}`);
      }
      if (postings.length > 15) console.log(`  … ${postings.length - 15} more`);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
