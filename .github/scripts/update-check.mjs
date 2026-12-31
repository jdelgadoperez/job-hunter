// Run the documented updater across a commit that changes package-lock.json, with an npm that
// rewrites that file (#297). Works on every OS, from the repo root, on a disposable checkout: it
// creates branches and commits. The "upstream" is a local branch, so nothing is pushed.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const windows = process.platform === "win32";
// npm is a .cmd file on Windows, which only starts through a shell.
const npm = (args, env = process.env) =>
  execFileSync("npm", args, { encoding: "utf8", env, shell: windows });
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const lockfileStatus = () => git("status", "--porcelain", "--", "package-lock.json");
function check(ok, message) {
  if (!ok) throw new Error(message);
}

/** An environment where `npm` is the given version. */
function withNpm(version) {
  const prefix = mkdtempSync(join(tmpdir(), "npm-"));
  npm(["install", "--global", "--prefix", prefix, `npm@${version}`]);
  const env = {
    ...process.env,
    PATH: `${windows ? prefix : join(prefix, "bin")}${delimiter}${process.env.PATH}`,
    JOB_HUNTER_UPDATE_NO_RESTART: "1",
  };
  const actual = npm(["--version"], env).trim();
  check(
    actual === version || actual.startsWith(`${version}.`),
    `Expected npm ${version}: ${actual}`,
  );
  return env;
}

/** What the installer did before it used --no-save. */
function rewriteLockfile(version, env) {
  npm(["install", "--ignore-scripts", "--no-audit", "--no-fund"], env);
  if (lockfileStatus() === "") {
    console.log(
      `::warning::npm ${version} didn't rewrite the lockfile, so its recovery is untested`,
    );
  }
}

check(
  git("status", "--porcelain") === "",
  `The installer left changes:\n${git("status", "--short")}`,
);

// npm 11.6.2 deletes optional packages' entries as well as changing flags.
rewriteLockfile("11.6.2", withNpm("11.6.2"));
execFileSync("node", ["scripts/restore-lockfile.mjs"], { stdio: "inherit" });
check(lockfileStatus() === "", "restore-lockfile.mjs didn't undo what npm 11.6.2 changed");

// Upstream moves on by one commit that changes the lockfile.
git("switch", "--create", "update-check-upstream");
for (const file of ["package.json", "package-lock.json"]) {
  const json = JSON.parse(readFileSync(file, "utf8"));
  json.version = "999.0.0";
  if (json.packages) json.packages[""].version = "999.0.0";
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
}
const identity = ["-c", "user.name=ci", "-c", "user.email=ci@example.invalid"];
git(...identity, "commit", "--no-verify", "--quiet", "--all", "--message", "chore: new lockfile");
const upstream = git("rev-parse", "HEAD");
git("switch", "--create", "update-check", "HEAD~1");
git("branch", "--set-upstream-to", "update-check-upstream");

const env = withNpm("10");
rewriteLockfile("10", env);
const [command, args] = windows
  ? ["powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "update.ps1"]]
  : ["bash", ["update.sh"]];
// No stdin, like the dashboard's button: nothing may wait for an answer.
execFileSync(command, args, { env, stdio: ["ignore", "inherit", "inherit"] });

check(git("rev-parse", "HEAD") === upstream, "The updater didn't move to the new commit");
check(lockfileStatus() === "", "The updater left package-lock.json modified");
console.log("Updated across a lockfile change with npm 10");
