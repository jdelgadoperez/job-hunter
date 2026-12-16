import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Companies } from "./Companies";

type Bodies = {
  companies?: { careersUrl: string; name?: string }[];
  all?: unknown[];
  manualReview?: { careersUrl: string; name?: string }[];
  needsAttention?: {
    careersUrl: string;
    company: string;
    message: string;
    consecutiveFailures: number;
  }[];
};

function mockFetch(bodies: Bodies) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const body = (() => {
        if (url.includes("/api/companies/all")) return bodies.all ?? [];
        if (url.includes("/api/companies/needs-attention")) return bodies.needsAttention ?? [];
        if (url.includes("/api/companies/manual-review")) return bodies.manualReview ?? [];
        if (url.includes("/api/search-links")) {
          return { keywords: [], keyword: "", remote: false, links: [] };
        }
        if (url.includes("/api/scan/retry-failed") && init?.method === "POST") {
          return {
            state: "running",
            message: null,
            current: null,
            total: null,
            count: null,
            warnings: [],
            error: null,
            startedAt: "2026-07-01T00:00:00.000Z",
            finishedAt: null,
            recent: [],
          };
        }
        if (url.includes("/api/companies")) return bodies.companies ?? [];
        return [];
      })();
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        json: () => Promise.resolve(body),
      });
    }),
  );
}

/** Route requests dynamically via a callback, for tests where the response changes over time
 *  (e.g. scan-status polling transitioning from "running" to "done"). */
function mockFetchWith(router: (url: string, init?: RequestInit) => unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const body = router(url, init);
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        json: () => Promise.resolve(body),
      });
    }),
  );
}

function renderCompanies() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return render(<Companies />, { wrapper });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const overview = (over: Record<string, unknown>) => ({
  careersUrl: "https://boards.greenhouse.io/acme",
  name: "Acme",
  tracked: false,
  lastCheckedAt: "2026-07-01T00:00:00Z",
  openPostings: 3,
  failure: null,
  method: "greenhouse",
  ...over,
});

const boom = {
  careersUrl: "https://boom.com/careers",
  company: "Boom",
  message: "render crashed",
  consecutiveFailures: 5,
};
const boomRow = overview({
  careersUrl: boom.careersUrl,
  name: "Boom",
  method: "browser",
  failure: { message: boom.message, consecutiveFailures: 5 },
});

describe("Companies failing view", () => {
  it("says how many are failing, and how many for 5+ scans, in the header", async () => {
    mockFetch({
      all: [
        overview({}),
        boomRow,
        overview({
          careersUrl: "https://flaky.example/careers",
          name: "Flaky",
          failure: { message: "HTTP 503", consecutiveFailures: 1 },
        }),
      ],
      needsAttention: [boom],
    });
    renderCompanies();

    expect(await screen.findByRole("button", { name: "2 failing" })).toBeInTheDocument();
    expect(screen.getByText(/1 for 5\+ scans in a row/)).toBeInTheDocument();
  });

  it("jumps the table to Failing from the header, longest-failing first, with reasons", async () => {
    mockFetch({
      all: [
        overview({}),
        overview({
          careersUrl: "https://flaky.example/careers",
          name: "Flaky",
          failure: { message: "unexpected status 503", consecutiveFailures: 1 },
        }),
        overview({
          careersUrl: "https://job-boards.greenhouse.io/gone",
          name: "Gone",
          failure: { message: "unexpected status 404", consecutiveFailures: 9 },
        }),
      ],
    });
    renderCompanies();

    await userEvent.click(await screen.findByRole("button", { name: "2 failing" }));
    expect(screen.getByRole("button", { name: /^Failing/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Gone"),
      expect.stringContaining("Flaky"),
    ]);
    expect(rows[0]).toHaveTextContent("Job board not found (404)");
    expect(rows[1]).toHaveTextContent("server error (503)");
  });

  it("offers no rescan when nothing has failed 5+ scans in a row", async () => {
    mockFetch({ all: [boomRow], needsAttention: [] });
    renderCompanies();
    await userEvent.click(await screen.findByRole("button", { name: /^Failing/ }));
    expect(screen.queryByRole("button", { name: /^Rescan/ })).not.toBeInTheDocument();
  });

  it("rescans the 5+ failures from the Failing view", async () => {
    mockFetch({ all: [boomRow], needsAttention: [boom] });
    renderCompanies();

    await userEvent.click(await screen.findByRole("button", { name: /^Failing/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Rescan 1" }));

    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            (call) =>
              String(call[0]).includes("/api/scan/retry-failed") && call[1]?.method === "POST",
          ),
      ).toBe(true),
    );
  });

  it("refreshes the rescan count after a scan completes", async () => {
    let needsAttentionBody: unknown[] = [boom];
    let scanState = "running";

    mockFetchWith((url) => {
      if (url.includes("/api/companies/needs-attention")) return needsAttentionBody;
      if (url.includes("/api/companies/all")) return [boomRow];
      if (url.includes("/api/scan/status")) {
        return {
          state: scanState,
          message: null,
          current: null,
          total: null,
          count: null,
          warnings: [],
          error: null,
          startedAt: "2026-07-01T00:00:00.000Z",
          finishedAt: scanState === "done" ? "2026-07-01T00:05:00.000Z" : null,
          recent: [],
        };
      }
      return [];
    });

    renderCompanies();
    await userEvent.click(await screen.findByRole("button", { name: /^Failing/ }));
    expect(await screen.findByRole("button", { name: "Rescan 1" })).toBeInTheDocument();

    // The retry scan finishes in the background and the company drops off the server's list.
    // useScanStatus polls every 1s (real timers) until it sees "done", which invalidates the query.
    needsAttentionBody = [];
    scanState = "done";

    await waitFor(
      () => expect(screen.queryByRole("button", { name: /^Rescan/ })).not.toBeInTheDocument(),
      { timeout: 5000 },
    );
  });
});

describe("Companies tracked view", () => {
  const acme = overview({ careersUrl: "https://acme.co", name: "Acme", tracked: true });

  async function openTracked() {
    renderCompanies();
    await userEvent.click(await screen.findByRole("button", { name: "1 tracked by you" }));
    await screen.findByRole("button", { name: /^remove$/i });
  }

  it("removing a tracked company requires a confirm click", async () => {
    mockFetch({ all: [acme, overview({})] });
    await openTracked();
    expect(screen.getByRole("table")).not.toHaveTextContent("boards.greenhouse.io/acme");

    await userEvent.click(screen.getByRole("button", { name: /^remove$/i }));
    // First click reveals a confirm; the untrack request has not fired yet.
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          (call) => String(call[0]).includes("/api/companies?url=") && call[1]?.method === "DELETE",
        ),
    ).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: /confirm/i }));
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            (call) =>
              String(call[0]).includes(
                `/api/companies?url=${encodeURIComponent("https://acme.co")}`,
              ) && call[1]?.method === "DELETE",
          ),
      ).toBe(true),
    );
  });

  it("cancel resets the confirm state without removing", async () => {
    mockFetch({ all: [acme] });
    await openTracked();
    await userEvent.click(screen.getByRole("button", { name: /^remove$/i }));
    await userEvent.click(screen.getByRole("button", { name: /cancel/i }));

    expect(screen.getByRole("button", { name: /^remove$/i })).toBeInTheDocument();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          (call) => String(call[0]).includes("/api/companies?url=") && call[1]?.method === "DELETE",
        ),
    ).toBe(false);
  });

  it("offers no remove on directory companies", async () => {
    mockFetch({ all: [overview({})] });
    renderCompanies();
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: /^remove$/i })).not.toBeInTheDocument();
  });

  it("points to the add form when nothing is tracked", async () => {
    mockFetch({ all: [overview({})] });
    renderCompanies();
    await userEvent.click(await screen.findByRole("button", { name: "0 tracked by you" }));
    expect(screen.getByText(/aren't tracking any companies yet/)).toBeInTheDocument();
  });
});

describe("All companies", () => {
  it("lists every company with how it is scanned, its open roles and status", async () => {
    mockFetch({
      all: [
        overview({}),
        overview({
          careersUrl: "https://boom.example/careers",
          name: "Boom",
          method: "browser",
          openPostings: 0,
          failure: { message: "HTTP 503", consecutiveFailures: 2 },
        }),
        overview({
          careersUrl: "https://www.linkedin.com/company/bigco/jobs",
          name: "BigCo",
          method: "manual",
        }),
      ],
    });
    renderCompanies();

    expect(await screen.findByRole("heading", { name: "All companies" })).toBeInTheDocument();
    const table = await screen.findByRole("table");
    expect(table).toHaveTextContent("Acme");
    expect(table).toHaveTextContent("Greenhouse");
    expect(table).toHaveTextContent("Web page");
    expect(table).toHaveTextContent("Failing · 2 scans");
    expect(table).toHaveTextContent("Review manually");
    expect(screen.getByText(/3 companies known/)).toBeInTheDocument();
  });

  it("filters to failing companies and searches by name", async () => {
    mockFetch({
      all: [
        overview({}),
        overview({
          careersUrl: "https://boom.example/careers",
          name: "Boom",
          method: "browser",
          failure: { message: "HTTP 503", consecutiveFailures: 1 },
        }),
      ],
    });
    renderCompanies();

    const table = await screen.findByRole("table");
    await userEvent.click(screen.getByRole("button", { name: /^Failing/ }));
    expect(table).not.toHaveTextContent("Acme");
    expect(table).toHaveTextContent("Boom");

    await userEvent.click(screen.getByRole("button", { name: /^All/ }));
    await userEvent.type(screen.getByLabelText(/search all companies/i), "acm");
    expect(screen.getByRole("table")).toHaveTextContent("Acme");
    expect(screen.getByRole("table")).not.toHaveTextContent("Boom");
  });

  it("explains an empty directory", async () => {
    mockFetch({ all: [] });
    renderCompanies();
    expect(await screen.findByText(/Run a scan from the Home tab/i)).toBeInTheDocument();
  });
});

describe("Companies with a missing scan browser", () => {
  const banner = (n: number) =>
    overview({
      careersUrl: `https://c${n}.example/careers`,
      name: `Company ${n}`,
      method: "browser",
      failure: {
        message:
          "browserType.launch: Executable doesn't exist at /x/chrome-headless-shell\n╔══╗\n║ Looks like Playwright was just installed or updated. ║\n╚══╝",
        consecutiveFailures: 7,
      },
    });

  it("shows one install notice and never Playwright's banner", async () => {
    mockFetch({ all: Array.from({ length: 3 }, (_, i) => banner(i)) });
    renderCompanies();

    expect(
      await screen.findByText(/3 companies are failing because the browser/),
    ).toBeInTheDocument();
    expect(
      screen.getByText("npx playwright install chromium chromium-headless-shell"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Looks like Playwright/)).not.toBeInTheDocument();
    expect(screen.getAllByText("The scan browser isn't installed.")).toHaveLength(3);
  });
});
