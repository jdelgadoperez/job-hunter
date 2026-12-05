import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JobBoardFeeds } from "./JobBoardFeeds";

type Feed = { url: string; name?: string };

/** A tiny in-memory feeds API: GET lists, POST adds, DELETE removes. */
function mockFeedsApi(initial: Feed[]) {
  let feeds = [...initial];
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    let body: unknown = feeds;
    let status = 200;
    if (method === "POST") {
      const added = JSON.parse(String(init?.body)) as Feed;
      feeds = [...feeds.filter((f) => f.url !== added.url), added];
      body = feeds;
      status = 201;
    } else if (method === "DELETE") {
      const target = new URL(url, "http://localhost").searchParams.get("url");
      const before = feeds.length;
      feeds = feeds.filter((f) => f.url !== target);
      body = { removed: feeds.length < before };
    }
    return Promise.resolve({
      ok: true,
      status,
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
  return render(<JobBoardFeeds />, { wrapper });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("JobBoardFeeds", () => {
  it("shows an empty state when no feeds are added", async () => {
    mockFeedsApi([]);
    renderCard();
    expect(await screen.findByText("No job-board feeds yet.")).toBeInTheDocument();
  });

  it("lists feeds by name, with the URL underneath", async () => {
    mockFeedsApi([
      { url: "https://board.example/jobs.rss", name: "Example board" },
      { url: "https://other.example/feed" },
    ]);
    renderCard();
    expect(await screen.findByText("Example board")).toBeInTheDocument();
    expect(screen.getByText("https://board.example/jobs.rss")).toBeInTheDocument();
    expect(screen.getByText("https://other.example/feed")).toBeInTheDocument();
    expect(screen.getByText("2 feeds")).toBeInTheDocument();
  });

  it("adds a feed and clears the form", async () => {
    const fetchMock = mockFeedsApi([]);
    renderCard();
    await screen.findByText("No job-board feeds yet.");

    const user = userEvent.setup();
    const urlInput = screen.getByLabelText("Feed URL");
    await user.type(urlInput, "https://board.example/jobs.rss");
    await user.type(screen.getByLabelText("Feed name"), "Example board");
    await user.click(screen.getByRole("button", { name: "Add feed" }));

    expect(await screen.findByText("Example board")).toBeInTheDocument();
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      url: "https://board.example/jobs.rss",
      name: "Example board",
    });
    await waitFor(() => expect(urlInput).toHaveValue(""));
  });

  it("keeps Add disabled until a URL is typed", async () => {
    mockFeedsApi([]);
    renderCard();
    await screen.findByText("No job-board feeds yet.");
    expect(screen.getByRole("button", { name: "Add feed" })).toBeDisabled();
  });

  it("says '1 feed' for a single feed", async () => {
    mockFeedsApi([{ url: "https://board.example/jobs.rss" }]);
    renderCard();
    expect(await screen.findByText("1 feed")).toBeInTheDocument();
  });

  it("shows an error when removing fails", async () => {
    mockFeedsApi([{ url: "https://board.example/jobs.rss", name: "Example board" }]);
    renderCard();
    const user = userEvent.setup();
    const remove = await screen.findByRole("button", { name: "Remove feed Example board" });
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: () => Promise.resolve({ error: "disk full" }),
        }),
      ),
    );
    await user.click(remove);
    expect(await screen.findByText(/disk full|500/)).toBeInTheDocument();
  });

  it("removes a feed", async () => {
    mockFeedsApi([{ url: "https://board.example/jobs.rss", name: "Example board" }]);
    renderCard();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Remove feed Example board" }));
    expect(await screen.findByText("No job-board feeds yet.")).toBeInTheDocument();
  });
});
