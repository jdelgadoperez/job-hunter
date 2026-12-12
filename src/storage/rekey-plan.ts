import { makePostingId } from "@app/discovery/posting-id";

/** The stored fields a posting's id is computed from, plus what picks the row to keep. */
export type RekeyRow = {
  id: string;
  url: string;
  title: string;
  source: string;
  expiredAt: string | null;
  fetchedAt: string;
};

/**
 * How to move stored postings onto the current `makePostingId`:
 * - `renames`: give the kept row of each job its current id (old → new);
 * - `duplicates`: other rows that turn out to be the same job. They keep their old id and are
 *   marked expired (they're the same job as `keptId`, which stays live), so whatever the store
 *   keeps on them (score, saved/applied state) can move to the kept row.
 */
export type RekeyPlan = {
  renames: { from: string; to: string }[];
  duplicates: { id: string; keptId: string }[];
};

/**
 * Group rows by their current id and pick one row per job to keep: a row already on the current
 * id, else a live one, else the most recently fetched. Pure, so the SQLite and Postgres stores
 * migrate the same way. Rows already on the current id with no duplicates produce nothing, so
 * running it twice is a no-op.
 */
export function planRekey(rows: readonly RekeyRow[]): RekeyPlan {
  const groups = new Map<string, RekeyRow[]>();
  for (const row of rows) {
    const id = makePostingId({ source: row.source, title: row.title, url: row.url });
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }

  const plan: RekeyPlan = { renames: [], duplicates: [] };
  for (const [id, group] of groups) {
    const kept = [...group].sort(
      (a, b) => rank(b, id) - rank(a, id) || cmp(b.fetchedAt, a.fetchedAt),
    )[0];
    if (!kept) continue;
    if (kept.id !== id) plan.renames.push({ from: kept.id, to: id });
    for (const row of group) {
      if (row !== kept) plan.duplicates.push({ id: row.id, keptId: id });
    }
  }
  return plan;
}

/** Already on the current id beats live, which beats expired. */
function rank(row: RekeyRow, currentId: string): number {
  if (row.id === currentId) return 2;
  return row.expiredAt === null ? 1 : 0;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
