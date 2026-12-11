import { errorMessage } from "@app/net/error-message";
import postgres from "postgres";
import { applyPendingMigrations, listPendingMigrations } from "./apply-migrations";

/**
 * `npm run migrate [-- --dry-run]`: apply (or, with `--dry-run`, list) the committed migrations the
 * hosted database is missing, using the same runner and the same `DATABASE_URL` as the scanner
 * worker's startup self-heal. Run by `.github/workflows/migrate.yml`. Smoke-only (live Postgres), like
 * the worker entrypoint; the logic lives in `apply-migrations.ts`, which is unit-tested.
 *
 * Unlike the worker, an unreadable migration ledger is fatal here: this command exists only to
 * migrate, so it fails loudly instead of skipping.
 */
async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("[migrate] DATABASE_URL is required (service-role Postgres connection).");
    process.exitCode = 1;
    return;
  }
  const dryRun = process.argv.includes("--dry-run");
  // Idempotent migrations emit "… does not exist, skipping" notices; keep the CI log readable.
  const sql = postgres(url, { onnotice: () => {} });
  try {
    const pending = await listPendingMigrations(sql);
    if (pending.length === 0) {
      console.log("[migrate] schema up to date; nothing to apply.");
      return;
    }
    for (const migration of pending) {
      console.log(`[migrate] pending: ${migration.version}_${migration.name}`);
    }
    if (dryRun) {
      console.log(`[migrate] dry run: ${pending.length} migration(s) would be applied.`);
      return;
    }
    const applied = await applyPendingMigrations(sql, {
      migrations: pending,
      log: (message) => console.log(message.replace("[scanner]", "[migrate]")),
    });
    if (applied === null) {
      // The ledger read just succeeded above, so this is a lost connection or a permissions change
      // mid-run; the reason is already logged.
      process.exitCode = 1;
      return;
    }
    console.log(`[migrate] applied ${applied.length} migration(s).`);
  } catch (error) {
    console.error(`[migrate] failed: ${errorMessage(error)}`);
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
}

void main();
