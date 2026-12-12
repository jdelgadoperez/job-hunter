import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

// App mounts every view at once, so respond to each endpoint with a valid benign shape.
function mockAllEndpoints() {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        json: () => Promise.resolve(bodyFor(url)),
      }),
    ),
  );
}

function bodyFor(url: string): unknown {
  if (url.startsWith("/api/matches?")) {
    return { items: [], total: 0, countries: [], unknownLocation: 0 };
  }
  if (url.includes("/api/version"))
    return { version: "1.0.0", behind: null, updateAvailable: false };
  if (url.includes("/api/update/status")) {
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
    };
  }
  if (url.includes("/api/settings")) {
    return {
      hasAnthropicKey: false,
      scorerModel: null,
      defaultScorerModel: "claude-sonnet-5-5",
      scorerModels: [],
      scorerProvider: null,
      homeCountry: null,
      hasTheMuseKey: false,
      feedUrl: null,
      hasFeedKey: false,
      resumeParser: "keywords",
    };
  }
  if (url.includes("/api/score/status")) {
    return {
      state: "idle",
      message: null,
      counts: null,
      estimate: null,
      abortedOnLimit: false,
      warnings: [],
      error: null,
      startedAt: null,
      finishedAt: null,
    };
  }
  if (url.includes("/api/scan")) {
    return {
      state: "idle",
      message: null,
      current: null,
      total: null,
      count: null,
      warnings: [],
      error: null,
      startedAt: null,
      finishedAt: null,
      recent: [],
    };
  }
  if (url.includes("/api/profile") || url.includes("/api/scans/latest")) return null;
  return [];
}

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return render(<App />, { wrapper });
}

beforeEach(() => {
  window.location.hash = "";
  // The Matches view remembers its filters; each test starts without one.
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("update banner", () => {
  it("shows the update notice with an Update now button when an update is available", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          json: () =>
            Promise.resolve(
              url.includes("/api/version")
                ? { version: "1.0.0", behind: 2, updateAvailable: true }
                : bodyFor(url),
            ),
        }),
      ),
    );
    renderApp();

    const banner = await screen.findByText(/An update is available/i);
    expect(banner).toHaveTextContent("2 new commits");
    expect(screen.getByRole("button", { name: "Update now" })).toBeInTheDocument();
  });
});

describe("App tab navigation", () => {
  it("keeps Matches filter state when switching tabs and back", async () => {
    mockAllEndpoints();
    renderApp();

    await userEvent.click(screen.getByRole("button", { name: "Matches" }));
    const slider = await screen.findByLabelText(/minimum score/i);
    await waitFor(() => expect(slider).toBeVisible());

    // Change the filter, leave, and return.
    fireEvent.change(slider, { target: { value: "75" } });
    expect(screen.getByText(/Minimum score:/i)).toHaveTextContent("75");

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    await userEvent.click(screen.getByRole("button", { name: "Matches" }));

    // Because the tab stays mounted, the filter survives the round-trip.
    expect(screen.getByText(/Minimum score:/i)).toHaveTextContent("75");
  });
});

describe("App accessibility", () => {
  it("names the browser tab after the current view", async () => {
    mockAllEndpoints();
    renderApp();
    await waitFor(() => expect(document.title).toBe("Home · job-hunter"));
    window.location.hash = "matches";
    await waitFor(() => expect(document.title).toBe("Matches · job-hunter"));
  });

  it("opens the Matches tab from a link that carries its filters", async () => {
    mockAllEndpoints();
    window.location.hash = "matches?min=70&remote=1";
    renderApp();
    await waitFor(() => expect(document.title).toBe("Matches · job-hunter"));
    expect(await screen.findByLabelText("Remote only")).toBeChecked();
  });

  it("offers a skip link that moves focus to the content without changing the tab", async () => {
    mockAllEndpoints();
    window.location.hash = "matches";
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Skip to content" }));
    expect(document.activeElement?.id).toBe("main");
    expect(window.location.hash).toBe("#matches");
  });

  it("treats the phone menu as a dialog: focus moves in, Escape closes it, focus returns", async () => {
    mockAllEndpoints();
    renderApp();
    const button = screen.getByRole("button", { name: "Open menu" });
    fireEvent.click(button);

    const dialog = screen.getByRole("dialog", { name: "Menu" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.getElementById("main")?.closest("[inert]")).not.toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(document.getElementById("main")?.closest("[inert]")).toBeNull();
  });

  it("closes the phone menu when the window widens past the breakpoint", async () => {
    mockAllEndpoints();
    let onChange: (() => void) | undefined;
    const query = {
      matches: false,
      addEventListener: (_: string, cb: () => void) => {
        onChange = cb;
      },
      removeEventListener: () => {},
    };
    vi.stubGlobal("matchMedia", () => query);
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    expect(screen.getByRole("dialog", { name: "Menu" })).toBeInTheDocument();

    query.matches = true;
    act(() => onChange?.());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.getElementById("main")?.closest("[inert]")).toBeNull();
  });

  it("moves focus to the new view when a tab is picked from the phone menu", async () => {
    mockAllEndpoints();
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const dialog = screen.getByRole("dialog", { name: "Menu" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Matches" }));
    expect(document.activeElement?.id).toBe("main");
  });
});
