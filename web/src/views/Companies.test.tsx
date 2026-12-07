import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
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

describe("Companies needs-attention panel", () => {
  it("does not render the panel when the needs-attention list is empty", async () => {
    mockFetch({ needsAttention: [] });
    renderCompanies();
    await waitFor(() => expect(screen.queryByText(/Needs attention/i)).not.toBeInTheDocument());
  });

  it("renders each company with its message and failure count", async () => {
    mockFetch({
      needsAttention: [
        {
          careersUrl: "https://boom.com/careers",
          company: "Boom",
          message: "render crashed",
          consecutiveFailures: 5,
        },
      ],
    });
    renderCompanies();

    await waitFor(() => expect(screen.getByText(/Needs attention \(1\)/i)).toBeInTheDocument());
    expect(screen.getByText("Boom")).toBeInTheDocument();
    expect(screen.getByText(/render crashed/)).toBeInTheDocument();
    expect(screen.getByText(/5 scans/)).toBeInTheDocument();
  });

  it("triggers a rescan when the Rescan button is clicked", async () => {
    mockFetch({
      needsAttention: [
        {
          careersUrl: "https://boom.com/careers",
          company: "Boom",
          message: "render crashed",
          consecutiveFailures: 5,
        },
      ],
    });
    renderCompanies();

    const button = await screen.findByRole("button", { name: "Rescan" });
    await userEvent.click(button);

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

  it("refreshes the needs-attention panel after a scan completes", async () => {
    const recovered = {
      careersUrl: "https://boom.com/careers",
      company: "Boom",
      message: "render crashed",
      consecutiveFailures: 5,
    };
    let needsAttentionBody: unknown[] = [recovered];
    let scanState = "running";

    mockFetchWith((url) => {
      if (url.includes("/api/companies/needs-attention")) return needsAttentionBody;
      if (url.includes("/api/companies/manual-review")) return [];
      if (url.includes("/api/companies/all")) return [];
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
      if (url.includes("/api/companies")) return [];
      return [];
    });

    renderCompanies();

    await waitFor(() => expect(screen.getByText(/Needs attention \(1\)/i)).toBeInTheDocument());

    // The scan completes in the background (the Rescan button's retry scan); the company recovers
    // and is cleared from failed_leads server-side. useScanStatus polls every 1s (real timers) until
    // it observes the "done" transition, which should invalidate the needs-attention query.
    needsAttentionBody = [];
    scanState = "done";

    await waitFor(() => expect(screen.queryByText(/Needs attention/i)).not.toBeInTheDocument(), {
      timeout: 5000,
    });
  });
});

describe("Companies remove confirm", () => {
  it("removing a company requires a confirm click", async () => {
    mockFetch({ companies: [{ careersUrl: "https://acme.co", name: "Acme" }] });
    renderCompanies();

    await screen.findByText("Acme");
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
    mockFetch({ companies: [{ careersUrl: "https://acme.co", name: "Acme" }] });
    renderCompanies();

    await screen.findByText("Acme");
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
});

describe("All companies", () => {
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

describe("Needs attention with a missing scan browser", () => {
  const banner = (n: number) => ({
    careersUrl: `https://c${n}.example/careers`,
    company: `Company ${n}`,
    message:
      "browserType.launch: Executable doesn't exist at /x/chrome-headless-shell\n╔══╗\n║ Looks like Playwright was just installed or updated. ║\n╚══╝",
    consecutiveFailures: 7,
  });

  it("shows one install notice instead of Playwright's banner, and caps the list", async () => {
    mockFetch({ needsAttention: Array.from({ length: 8 }, (_, i) => banner(i)) });
    renderCompanies();

    expect(await screen.findByText(/8 of these failed because the browser/)).toBeInTheDocument();
    expect(
      screen.getByText("npx playwright install chromium chromium-headless-shell"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Looks like Playwright/)).not.toBeInTheDocument();
    expect(screen.getAllByText("The scan browser isn't installed.")).toHaveLength(6);

    await userEvent.click(screen.getByRole("button", { name: "Show all 8" }));
    expect(screen.getAllByText("The scan browser isn't installed.")).toHaveLength(8);
  });
});
