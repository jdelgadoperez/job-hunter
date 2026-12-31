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
    {
      id: "user-example",
      name: "Example Jobs",
      url: `https://jobs.example.org/search?q=${encodeURIComponent(keyword)}`,
      applied: ["keyword"],
      custom: { name: "Example Jobs", url: "https://jobs.example.org/search", keyword: "q" },
    },
    { id: "usajobs", name: "USAJobs", url: "https://www.usajobs.gov/search/results/", applied: [] },
  ],
});

function mockApi(manualReview: { careersUrl: string; name?: string }[] = [], saveError?: string) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const parsed = new URL(url, "http://localhost");
    let body: unknown = {};
    if (parsed.pathname === "/api/search-links" && (init?.method ?? "GET") === "GET") {
      body = view(
        parsed.searchParams.get("keyword") ?? "vet tech",
        parsed.searchParams.get("remote") === "true",
      );
    } else if (parsed.pathname === "/api/companies/manual-review") {
      body = manualReview;
    } else if (parsed.pathname.endsWith("/opened") && init?.method === "POST") {
      body = { ok: true };
    } else if (init?.method === "DELETE") {
      body = { removed: true };
    } else if (init?.method === "POST" || init?.method === "PUT") {
      if (saveError) {
        return Promise.resolve({
          ok: false,
          status: 400,
          statusText: "Bad Request",
          json: () => Promise.resolve({ error: saveError }),
        });
      }
      body = { id: "user-example", ...JSON.parse(String(init.body)) };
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

  const saveCall = (mock: ReturnType<typeof mockApi>, method: string) => {
    const call = mock.mock.calls.find(([, init]) => init?.method === method);
    return call && { url: call[0], body: call[1]?.body && JSON.parse(String(call[1].body)) };
  };

  it("adds a board, leaving out the filters that were left blank", async () => {
    const fetchMock = mockApi();
    renderCard();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add a board" }));
    await user.type(screen.getByLabelText("Board name"), "Other Jobs");
    await user.type(screen.getByLabelText("Search page URL"), "https://other.example/search");
    await user.type(screen.getByLabelText("Keyword parameter"), "q");
    await user.type(screen.getByLabelText("Remote filter"), "remote=true");
    await user.click(screen.getByRole("button", { name: "Add board" }));
    await waitFor(() =>
      expect(saveCall(fetchMock, "POST")).toEqual({
        url: "/api/search-links",
        body: {
          name: "Other Jobs",
          url: "https://other.example/search",
          keyword: "q",
          remote: "remote=true",
        },
      }),
    );
    await waitFor(() => expect(screen.queryByLabelText("Board name")).not.toBeInTheDocument());
  });

  it("edits and removes only the user's own boards", async () => {
    const fetchMock = mockApi();
    renderCard();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit Example Jobs" }));
    expect(screen.queryByRole("button", { name: "Edit LinkedIn" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Search page URL")).toHaveValue("https://jobs.example.org/search");
    await user.clear(screen.getByLabelText("Keyword parameter"));
    await user.type(screen.getByLabelText("Location parameter"), "where");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(saveCall(fetchMock, "PUT")).toEqual({
        url: "/api/search-links/user-example",
        body: { name: "Example Jobs", url: "https://jobs.example.org/search", location: "where" },
      }),
    );

    await user.click(screen.getByRole("button", { name: "Remove Example Jobs" }));
    await waitFor(() =>
      expect(saveCall(fetchMock, "DELETE")?.url).toBe("/api/search-links/user-example"),
    );
  });

  it("keeps the form open with the server's message when a board isn't accepted", async () => {
    mockApi([], "search URLs must start with http:// or https://");
    renderCard();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add a board" }));
    await user.type(screen.getByLabelText("Board name"), "Other Jobs");
    await user.type(screen.getByLabelText("Search page URL"), "ftp://other.example/");
    await user.click(screen.getByRole("button", { name: "Add board" }));
    expect(await screen.findByText(/must start with http/)).toBeInTheDocument();
    expect(screen.getByLabelText("Board name")).toHaveValue("Other Jobs");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Board name")).not.toBeInTheDocument();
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
