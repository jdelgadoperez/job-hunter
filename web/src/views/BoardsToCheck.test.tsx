import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoardsToCheck } from "./BoardsToCheck";

const view = (keyword: string, remote: boolean) => ({
  keywords: ["vet tech", "veterinary technician"],
  keyword,
  remote,
  links: [
    {
      id: "linkedin",
      name: "LinkedIn",
      url: `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(keyword)}`,
      applied: remote ? ["keyword", "remote"] : ["keyword"],
      lastOpened: "2026-12-01T00:00:00.000Z",
    },
    { id: "usajobs", name: "USAJobs", url: "https://www.usajobs.gov/search/results/", applied: [] },
  ],
});

function mockApi(manualReview: { careersUrl: string; name?: string }[] = []) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const parsed = new URL(url, "http://localhost");
    let body: unknown = {};
    if (parsed.pathname === "/api/search-links") {
      body = view(
        parsed.searchParams.get("keyword") ?? "vet tech",
        parsed.searchParams.get("remote") === "true",
      );
    } else if (parsed.pathname === "/api/companies/manual-review") {
      body = manualReview;
    } else if (parsed.pathname.endsWith("/opened") && init?.method === "POST") {
      body = { ok: true };
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      statusText: "OK",
      json: () => Promise.resolve(body),
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderCard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return render(<BoardsToCheck />, { wrapper });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("BoardsToCheck", () => {
  it("lists search links with their filters and when they were last opened", async () => {
    mockApi();
    renderCard();
    expect(await screen.findByText("LinkedIn")).toBeInTheDocument();
    expect(screen.getByText(/Filters: keyword · opened/)).toBeInTheDocument();
    expect(screen.getByText(/No filters .* not opened yet/)).toBeInTheDocument();
    expect(screen.getByLabelText("Search keyword")).toHaveValue("vet tech");
    const [link] = screen.getAllByRole("link", { name: /search/ });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("refetches with the keyword and remote filter, and records an open", async () => {
    const fetchMock = mockApi();
    renderCard();
    const user = userEvent.setup();
    const input = await screen.findByLabelText("Search keyword");
    await user.clear(input);
    await user.type(input, "rn");
    await user.click(screen.getByRole("checkbox", { name: "Remote only" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([url]) => url)).toContain(
        "/api/search-links?keyword=rn&remote=true",
      ),
    );
    expect(await screen.findByText(/Filters: keyword, remote/)).toBeInTheDocument();

    const [link] = screen.getAllByRole("link", { name: /search/ });
    link?.addEventListener("click", (e) => e.preventDefault());
    await user.click(link as HTMLElement);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/api/search-links/linkedin/opened"),
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("lists directory companies that only post on these boards", async () => {
    mockApi(
      Array.from({ length: 10 }, (_, i) => ({
        careersUrl: `https://www.linkedin.com/company/c${i}/jobs`,
        name: `Company ${String(i).padStart(2, "0")}`,
      })),
    );
    renderCard();
    expect(
      await screen.findByText("Directory companies that post on these boards (10)"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Company 09")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Show all 10" }));
    expect(screen.getByText("Company 09")).toBeInTheDocument();
  });
});
