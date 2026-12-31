import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createScriptUpdateRunner } from "./update-runner";

const REPO = resolve(import.meta.dirname, "../..");
const LOCKFILE = "package-lock.json";

type Lock = { version: string; packages: Record<string, Record<string, unknown>> };

const committedLock: Lock = {
  version: "1.0.0",
  packages: {
    "": { name: "app" },
    "node_modules/a": { version: "1.0.0", libc: ["glibc"], optional: true },
    "node_modules/b": { version: "2.0.0", peer: true },
    "node_modules/c": { version: "3.0.0", optional: true },
  },
};

/** The same lockfile as npm 10 rewrites it: extra flags, and no `libc`. */
const rewrittenLock: Lock = {
  version: "1.0.0",
  packages: {
    "": { name: "app" },
    "node_modules/a": { version: "1.0.0", dev: true, optional: true },
    "node_modules/b": { version: "2.0.0", dev: true, peer: true },
    "node_modules/c": { version: "3.0.0", optional: true },
  },
};

const without = (lock: Lock, path: string): Lock => ({
  ...lock,
  packages: Object.fromEntries(Object.entries(lock.packages).filter(([key]) => key !== path)),
});

const text = (lock: Lock) => `${JSON.stringify(lock, null, 2)}\n`;

/** Runs the real update.sh in a scratch clone, with a fake npm that behaves like npm 10. */
describe.skipIf(process.platform === "win32")("update.sh", () => {
  let dir: string;
  let clone: string;
  let previousNpm: string | undefined;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  const read = (file: string) => readFileSync(join(clone, file), "utf8");
  const update = async () => {
    const lines: string[] = [];
    const { exitCode } = await createScriptUpdateRunner(
      { command: "bash", args: [join(clone, "update.sh")] },
      clone,
    )((line) => lines.push(line));
    return { exitCode, output: lines.join("\n") };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "jh-update-script-"));
    const upstream = join(dir, "upstream");
    clone = join(dir, "clone");
    mkdirSync(join(upstream, "scripts"), { recursive: true });
    mkdirSync(join(upstream, "web/dist"), { recursive: true });
    copyFileSync(join(REPO, "update.sh"), join(upstream, "update.sh"));
    copyFileSync(
      join(REPO, "scripts/restore-lockfile.mjs"),
      join(upstream, "scripts/restore-lockfile.mjs"),
    );
    writeFileSync(join(upstream, "scripts/check-sqlite.mjs"), "");
    writeFileSync(join(upstream, "web/dist/index.html"), "");
    writeFileSync(join(upstream, "notes.txt"), "original\n");
    writeFileSync(join(upstream, LOCKFILE), text(committedLock));
    git(upstream, "init", "--quiet");
    git(upstream, "add", "--all");
    git(upstream, "commit", "--quiet", "--message", "one");
    git(dir, "clone", "--quiet", upstream, clone);
    writeFileSync(join(upstream, LOCKFILE), text({ ...committedLock, version: "2.0.0" }));
    git(upstream, "commit", "--quiet", "--all", "--message", "two");

    // npm 10 rewrites the lockfile on any install that may save it. The runner puts the real
    // node's directory first on PATH, so shadow npm with an exported shell function, not a file.
    const bin = join(dir, "npm10");
    writeFileSync(
      bin,
      `#!/usr/bin/env bash
case " $* " in
  *" --no-save "*) ;;
  *" install "*) sed -i.bak 's/"version": "2.0.0"/"version": "2.0.0", "dev": true/' ${LOCKFILE}; rm ${LOCKFILE}.bak ;;
esac
`,
    );
    chmodSync(bin, 0o755);
    previousNpm = process.env["BASH_FUNC_npm%%"];
    process.env["BASH_FUNC_npm%%"] = `() { "${bin}" "$@"; }`;
  });

  afterEach(() => {
    if (previousNpm === undefined) delete process.env["BASH_FUNC_npm%%"];
    else process.env["BASH_FUNC_npm%%"] = previousNpm;
    rmSync(dir, { recursive: true, force: true });
  });

  it("updates across a lockfile change and leaves the lockfile as committed", async () => {
    expect((await update()).exitCode).toBe(0);
    expect(JSON.parse(read(LOCKFILE)).version).toBe("2.0.0");
    expect(git(clone, "status", "--porcelain")).toBe("");
  });

  it.each([
    ["npm 10 changed the lockfile's flags", rewrittenLock],
    ["npm 11.6 dropped an optional package", without(rewrittenLock, "node_modules/c")],
  ])("recovers when %s", async (_, lock) => {
    writeFileSync(join(clone, LOCKFILE), text(lock));
    const { exitCode, output } = await update();
    expect(output).toContain("Undid npm's own changes to package-lock.json.");
    expect(exitCode).toBe(0);
    expect(JSON.parse(read(LOCKFILE)).version).toBe("2.0.0");
    expect(git(clone, "status", "--porcelain")).toBe("");
  });

  it("keeps the user's changes to other files", async () => {
    writeFileSync(join(clone, LOCKFILE), text(rewrittenLock));
    writeFileSync(join(clone, "notes.txt"), "mine\n");
    expect((await update()).exitCode).toBe(0);
    expect(read("notes.txt")).toBe("mine\n");
  });

  it.each([
    [
      "changed version",
      {
        ...rewrittenLock,
        packages: { ...rewrittenLock.packages, "node_modules/a": { version: "1.5.0" } },
      },
    ],
    [
      "new package",
      { ...rewrittenLock, packages: { ...rewrittenLock.packages, "node_modules/d": {} } },
    ],
    ["removed required package", without(rewrittenLock, "node_modules/b")],
  ])("stops instead of discarding a %s", async (_, mine) => {
    writeFileSync(join(clone, LOCKFILE), text(mine));
    const { exitCode, output } = await update();
    expect(exitCode).not.toBe(0);
    expect(output).toContain("would be overwritten by merge");
    expect(read(LOCKFILE)).toBe(text(mine));
  });

  it.each([
    ["staged", text(rewrittenLock)],
    ["unparseable", "<<<<<<< not json\n"],
  ])("leaves a lockfile alone when it is %s", async (kind, content) => {
    writeFileSync(join(clone, LOCKFILE), content);
    if (kind === "staged") git(clone, "add", LOCKFILE);
    expect((await update()).exitCode).not.toBe(0);
    expect(read(LOCKFILE)).toBe(content);
  });
});
