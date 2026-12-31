// Undo npm's own edits to package-lock.json so `git pull` can replace the file. Some npm versions
// rewrite a lockfile written by a newer npm: npm 10 and early 11 change `dev`/`peer` flags and drop
// `libc` lists, and 11.5 to 11.6 also delete optional packages' entries. git then refuses to pull a
// commit that changes the lockfile. A lockfile that differs in any other way, or that has staged
// changes, is the user's own and is left alone; git explains what blocks it.
//
// Run by update.sh and update.ps1 from the repo root, before dependencies are refreshed: plain
// Node, built-in modules only. It never fails the update.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const LOCKFILE = "package-lock.json";
/** Package entry fields npm derives by itself, which differ between npm versions. */
const DERIVED = ["dev", "devOptional", "libc", "optional", "peer"];

const git = (...args) =>
  execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });

function withoutDerivedFields(lock) {
  const packages = Object.entries(lock.packages ?? {}).map(([path, entry]) => [
    path,
    Object.fromEntries(Object.entries(entry).filter(([field]) => !DERIVED.includes(field))),
  ]);
  return { ...lock, packages: Object.fromEntries(packages) };
}

/** Whether `current` is `committed` with only the kinds of change npm makes by itself. */
function onlyNpmChanges(committed, current) {
  const expected = withoutDerivedFields(committed);
  for (const [path, entry] of Object.entries(committed.packages ?? {})) {
    if (entry.optional && !current.packages?.[path]) delete expected.packages[path];
  }
  return isDeepStrictEqual(withoutDerivedFields(current), expected);
}

try {
  const changed = git("diff", "--name-only", "--", LOCKFILE).trim() !== "";
  const staged = git("diff", "--cached", "--name-only", "--", LOCKFILE).trim() !== "";
  if (changed && !staged) {
    const committed = JSON.parse(git("show", `HEAD:./${LOCKFILE}`));
    if (onlyNpmChanges(committed, JSON.parse(readFileSync(LOCKFILE, "utf8")))) {
      git("checkout", "--", LOCKFILE);
      console.log("Undid npm's own changes to package-lock.json.");
    }
  }
} catch (error) {
  // Leave the file as it is: if it blocks the pull, git says so.
  console.log(`Couldn't check package-lock.json for npm's changes: ${error.message}`);
}
