import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canSelfUpdate, createScriptUpdateRunner, updateScriptCommand } from "./update-runner";

describe("updateScriptCommand", () => {
  it("runs update.sh through bash off Windows", () => {
    expect(updateScriptCommand("darwin", "/repo")).toEqual({
      script: "/repo/update.sh",
      command: "bash",
      args: ["/repo/update.sh"],
    });
  });

  it("runs update.ps1 through PowerShell on Windows, with fixed arguments", () => {
    const cmd = updateScriptCommand("win32", "/repo");
    expect(cmd.command).toBe("powershell.exe");
    expect(cmd.script).toBe(join("/repo", "update.ps1"));
    expect(cmd.args.at(-1)).toBe(cmd.script);
    expect(cmd.args).toContain("-NonInteractive");
  });
});

describe("canSelfUpdate", () => {
  it("needs a git checkout that has the update script", () => {
    const dir = mkdtempSync(join(tmpdir(), "jh-update-"));
    expect(canSelfUpdate("linux", dir)).toBe(false);
    writeFileSync(join(dir, "update.sh"), "");
    expect(canSelfUpdate("linux", dir)).toBe(false);
    writeFileSync(join(dir, ".git"), "gitdir: elsewhere");
    expect(canSelfUpdate("linux", dir)).toBe(true);
  });
});

describe("createScriptUpdateRunner", () => {
  it("streams stdout and stderr lines, passes the no-restart flag, and reports the exit code", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jh-update-"));
    const script = join(dir, "update.sh");
    writeFileSync(
      script,
      [
        'echo "Pulling the latest version…"',
        'echo "warn" >&2',
        'echo "flag=$JOB_HUNTER_UPDATE_NO_RESTART cwd=$(basename "$PWD")"',
        "printf 'no newline'",
        "exit 3",
      ].join("\n"),
    );
    const lines: string[] = [];
    const result = await createScriptUpdateRunner(
      { command: "bash", args: [script] },
      dir,
    )((l) => lines.push(l));
    expect(result.exitCode).toBe(3);
    expect(lines).toEqual(
      expect.arrayContaining([
        "Pulling the latest version…",
        "warn",
        `flag=1 cwd=${dir.split("/").at(-1)}`,
        "no newline",
      ]),
    );
  });

  it("rejects when the program can't be started", async () => {
    await expect(
      createScriptUpdateRunner({ command: "definitely-not-a-real-program", args: [] })(() => {}),
    ).rejects.toThrow(/ENOENT/);
  });
});
