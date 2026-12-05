import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { UpdateRunner } from "./update-job";

/** Repo root, relative to this file (src/server/update-runner.ts). */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The program + fixed arguments that run a script on this platform. No shell string is built. */
export type ScriptCommand = { command: string; args: string[] };

/**
 * The update script for this platform and how to run it: `update.ps1` through Windows PowerShell,
 * `update.sh` through bash everywhere else. Paths are fixed; nothing comes from the request.
 */
export function updateScriptCommand(
  platform: NodeJS.Platform,
  root: string = ROOT,
): ScriptCommand & { script: string } {
  if (platform === "win32") {
    const script = join(root, "update.ps1");
    return {
      script,
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
    };
  }
  const script = join(root, "update.sh");
  return { script, command: "bash", args: [script] };
}

/** Whether this install can update itself from the dashboard: a git checkout with the script. */
export function canSelfUpdate(platform: NodeJS.Platform, root: string = ROOT): boolean {
  return existsSync(join(root, ".git")) && existsSync(updateScriptCommand(platform, root).script);
}

/** `PATH` with the running node's directory in front, so the script finds this node and its npm. */
export function withNodeOnPath(
  path: string | undefined,
  execPath: string = process.execPath,
): string {
  const nodeDir = dirname(execPath);
  return path ? `${nodeDir}${delimiter}${path}` : nodeDir;
}

/**
 * Build the runner that executes an update script. The script is told not to restart the
 * background service itself (`JOB_HUNTER_UPDATE_NO_RESTART=1`), because that would kill this
 * process, and with it the update, midway; the server restarts once the script has finished.
 * stdout and stderr are both reported line by line.
 *
 * The directory of the running `node` goes first on the child's PATH: launchd starts the service
 * with a bare system PATH, where `npm` (and the `node` its shebang asks for) aren't found when
 * Node came from nodejs.org, Homebrew or nvm.
 */
export function createScriptUpdateRunner(cmd: ScriptCommand, cwd: string = ROOT): UpdateRunner {
  return (onLine) =>
    new Promise((resolve, reject) => {
      const child = spawn(cmd.command, cmd.args, {
        cwd,
        env: {
          ...process.env,
          PATH: withNodeOnPath(process.env.PATH),
          JOB_HUNTER_UPDATE_NO_RESTART: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      const pipeLines = (stream: NodeJS.ReadableStream) => {
        let pending = "";
        stream.setEncoding("utf8");
        stream.on("data", (chunk: string) => {
          pending += chunk;
          const lines = pending.split(/\r?\n|\r/);
          pending = lines.pop() ?? "";
          for (const line of lines) onLine(line);
        });
        stream.on("end", () => {
          if (pending) onLine(pending);
          pending = "";
        });
      };
      pipeLines(child.stdout);
      pipeLines(child.stderr);
      child.on("error", reject);
      child.on("close", (exitCode) => resolve({ exitCode }));
    });
}
