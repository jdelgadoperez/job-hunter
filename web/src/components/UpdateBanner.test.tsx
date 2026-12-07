import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UpdateJobStatus, VersionInfo } from "../api";
import { RESTART_TIMEOUT_MS, UpdateBanner } from "./UpdateBanner";

const AVAILABLE: VersionInfo = { version: "1.0.0", behind: 3, updateAvailable: true };

function jobStatus(overrides: Partial<UpdateJobStatus> = {}): UpdateJobStatus {
  return {
    state: "idle",
    step: null,
    message: null,
    log: [],
    error: null,
    filesChanged: false,
    restart: "automatic",
    manualCommand: "./update.sh",
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

function response(status: number, body: unknown) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    json: () => Promise.resolve(body),
  });
}

/**
 * Fake server: `GET /api/update/status` answers from `statuses` in order (the last one repeats;
 * `"down"` rejects like a server that is restarting), `POST /api/update` answers `startReply`.
 */
function stubServer(
  statuses: Array<UpdateJobStatus | "down">,
  startReply: { status: number; body: unknown } = { status: 202, body: jobStatus() },
) {
  const queue = [...statuses];
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === "/api/update" && init?.method === "POST") {
      return response(startReply.status, startReply.body);
    }
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next === "down" || next === undefined) return Promise.reject(new TypeError("fetch failed"));
    return response(200, next);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderBanner(version: VersionInfo | undefined, reload = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  render(<UpdateBanner version={version} reload={reload} />, { wrapper });
  return reload;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("UpdateBanner", () => {
  it("renders nothing when no update is available and none is running", async () => {
    const fetchMock = stubServer([jobStatus()]);
    renderBanner({ version: "1.0.0", behind: 0, updateAvailable: false });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/update/i)).toBeNull();
  });

  it("idle: offers Update now next to the commit count", async () => {
    stubServer([jobStatus()]);
    renderBanner(AVAILABLE);
    expect(await screen.findByText(/An update is available \(3 new commits\)/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Update now" })).toBeVisible();
  });

  it("confirm: asks first, and Cancel goes back without starting", async () => {
    const fetchMock = stubServer([jobStatus()]);
    renderBanner(AVAILABLE);
    await userEvent.click(await screen.findByRole("button", { name: "Update now" }));
    expect(screen.getByText(/Update job-hunter now\?/)).toBeVisible();
    expect(screen.getByText(/this page reloads/)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Update now" })).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalledWith("/api/update", expect.anything());
  });

  it("confirm: tells a foreground user they'll restart it themselves", async () => {
    stubServer([jobStatus({ restart: "manual" })]);
    renderBanner(AVAILABLE);
    await userEvent.click(await screen.findByRole("button", { name: "Update now" }));
    expect(screen.getByText(/you'll restart job-hunter yourself/)).toBeVisible();
  });

  it("running: confirming starts the update and shows the current step", async () => {
    const running = jobStatus({
      state: "running",
      step: "install",
      message: "Installing dependencies…",
    });
    const fetchMock = stubServer([jobStatus()], { status: 202, body: running });
    renderBanner(AVAILABLE);
    await userEvent.click(await screen.findByRole("button", { name: "Update now" }));
    await userEvent.click(screen.getByRole("button", { name: "Update" }));

    expect(fetchMock).toHaveBeenCalledWith("/api/update", { method: "POST" });
    expect(await screen.findByText(/Step 2 of 3: Installing dependencies…/)).toBeVisible();
  });

  it("shows why the update couldn't start (e.g. a scan is running)", async () => {
    stubServer([jobStatus()], {
      status: 409,
      body: { error: "A scan or deep-score is running. Wait for it to finish, then update." },
    });
    renderBanner(AVAILABLE);
    await userEvent.click(await screen.findByRole("button", { name: "Update now" }));
    await userEvent.click(screen.getByRole("button", { name: "Update" }));
    expect(await screen.findByText(/Couldn't start the update: A scan/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Update now" })).toBeVisible();
  });

  it("error: explains the failure, shows the log and the manual command, and offers a retry", async () => {
    stubServer([
      jobStatus({
        state: "error",
        step: "pull",
        error: "Changes in your job-hunter folder block the update.",
        log: ["Pulling the latest version…", "error: Your local changes would be overwritten"],
      }),
    ]);
    renderBanner(AVAILABLE);
    expect(
      await screen.findByText(/Changes in your job-hunter folder block the update/),
    ).toBeVisible();
    expect(screen.getByText("./update.sh")).toBeVisible();
    expect(screen.getByText("Show the update log")).toBeVisible();
    expect(screen.getByText(/Your local changes would be overwritten/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("button", { name: "Update" })).toBeVisible();
  });

  it("error after the pull: says scans are paused until the update finishes", async () => {
    stubServer([
      jobStatus({
        state: "error",
        step: "install",
        filesChanged: true,
        error: "npm install failed. The log below shows why.",
      }),
    ]);
    renderBanner(AVAILABLE);
    expect(await screen.findByText(/scans are paused until the update finishes/)).toBeVisible();
  });

  it("done (foreground): asks for a restart and never reloads", async () => {
    stubServer([jobStatus({ state: "done", restart: "manual" })]);
    // The version check may already say "up to date"; the finished job keeps the banner up.
    const reload = renderBanner({ version: "1.0.0", behind: 0, updateAvailable: false });
    expect(await screen.findByText(/Stop job-hunter \(Ctrl\+C/)).toBeVisible();
    expect(reload).not.toHaveBeenCalled();
  });

  it("restarting → reload: reloads once the restarted server answers", async () => {
    stubServer([jobStatus({ state: "restarting", step: "restart" }), "down", jobStatus()]);
    const reload = renderBanner(AVAILABLE);
    expect(await screen.findByText(/Restarting job-hunter; this page reloads/)).toBeVisible();
    await waitFor(() => expect(reload).toHaveBeenCalledOnce(), { timeout: 5000 });
  });

  it("restarting: says it's still restarting after the timeout", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stubServer([jobStatus({ state: "restarting", step: "restart" }), "down"]);
    const reload = renderBanner(AVAILABLE);
    expect(await screen.findByText(/Restarting job-hunter/)).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RESTART_TIMEOUT_MS);
    });
    expect(screen.getByText(/Still restarting/)).toBeVisible();
    expect(reload).not.toHaveBeenCalled();
  });
});
