import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Matches } from "./Matches";

function mockMatches(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        json: () => Promise.resolve(body),
      }),
    ),
  );
}

function renderMatches() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return render(<Matches />, { wrapper });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

type PostingSeed = { id: string; title: string; company: string; country?: string };

function scored({ id, title, company, country }: PostingSeed) {
  return {
    posting: {
      id,
      company,
      title,
      url: `https://example.com/${id}`,
      source: "greenhouse",
      description: "",
      remote: true,
      ...(country ? { country } : {}),
      fetchedAt: new Date("2026-06-17T00:00:00Z").toISOString(),
    },
    result: { score: 90, matchedSkills: [], missingSkills: [] },
    action: null,
    expired: false,
  };
}

// Mock that honors the `search` query param so we can assert the search box drives the request.
function mockSearchableMatches(all: PostingSeed[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const search = new URL(url, "http://localhost").searchParams.get("search");
      const matched = search
        ? all.filter((p) => `${p.title} ${p.company}`.toLowerCase().includes(search.toLowerCase()))
        : all;
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        json: () => Promise.resolve(matched.map(scored)),
      });
    }),
  );
}

// Mock that mirrors the server's country filter (keep an exact match OR an unknown-country
// posting), so we can assert the aggregate count reflects what the server actually returns.
function mockCountryFilterableMatches(all: PostingSeed[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const country = new URL(url, "http://localhost").searchParams.get("country");
      const matched = country
        ? all.filter((p) => p.country === country || p.country === undefined)
        : all;
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        json: () => Promise.resolve(matched.map(scored)),
      });
    }),
  );
}

// Mock that also answers PUT/DELETE on /api/matches/:id/action, tracking each posting's action
// server-side so a GET fired by useMatchAction's onSettled refetch reflects it. Without this, the
// refetch that follows every mutation would overwrite the optimistic cache patch back to whatever
// `scored()`'s hardcoded `action: null` says, masking any real button-state bug.
function mockMatchesWithActions(seeds: PostingSeed[]) {
  const actions = new Map<string, "saved" | "dismissed" | "applied" | null>();
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const match = String(url).match(/\/api\/matches\/([^/]+)\/action/);
      const rawId = match?.[1];
      if (rawId !== undefined) {
        const id = decodeURIComponent(rawId);
        if (init?.method === "DELETE") {
          actions.set(id, null);
          return Promise.resolve({
            ok: true,
            status: 200,
            statusText: "OK",
            json: () => Promise.resolve({ removed: true }),
          });
        }
        const { action } = JSON.parse(String(init?.body));
        actions.set(id, action);
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          json: () => Promise.resolve({ ok: true }),
        });
      }
      const body = seeds.map((seed) => ({
        ...scored(seed),
        action: actions.get(seed.id) ?? null,
      }));
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        json: () => Promise.resolve(body),
      });
    }),
  );
}

describe("Matches search filter", () => {
  const seeds: PostingSeed[] = [
    { id: "a", title: "Staff Platform Engineer", company: "Acme" },
    { id: "b", title: "Frontend Engineer", company: "Globex" },
  ];

  it("narrows the list to matches for the committed search term on Enter", async () => {
    mockSearchableMatches(seeds);
    renderMatches();

    expect(await screen.findByText(/Staff Platform Engineer/)).toBeInTheDocument();
    expect(screen.getByText(/Frontend Engineer/)).toBeInTheDocument();

    const box = screen.getByLabelText(/search matches/i);
    fireEvent.change(box, { target: { value: "Globex" } });
    fireEvent.keyDown(box, { key: "Enter" });

    // The previous list stays up until the narrowed one arrives, so wait for the narrowing.
    await waitFor(() =>
      expect(screen.queryByText(/Staff Platform Engineer/)).not.toBeInTheDocument(),
    );
    expect(screen.getByText(/Frontend Engineer/)).toBeInTheDocument();
  });

  it("searches once typing pauses, without Enter", async () => {
    mockSearchableMatches(seeds);
    renderMatches();

    const box = await screen.findByLabelText(/search matches/i);
    await screen.findByText(/Staff Platform Engineer/);
    fireEvent.change(box, { target: { value: "Globex" } });

    await waitFor(() =>
      expect(screen.queryByText(/Staff Platform Engineer/)).not.toBeInTheDocument(),
    );
  });

  it("restores the full list when the search term is cleared", async () => {
    mockSearchableMatches(seeds);
    renderMatches();

    const box = await screen.findByLabelText(/search matches/i);
    fireEvent.change(box, { target: { value: "Globex" } });
    fireEvent.blur(box);
    await waitFor(() =>
      expect(screen.queryByText(/Staff Platform Engineer/)).not.toBeInTheDocument(),
    );

    fireEvent.change(box, { target: { value: "" } });
    fireEvent.blur(box);
    await waitFor(() => expect(screen.getByText(/Staff Platform Engineer/)).toBeInTheDocument());
  });
});

describe("Matches company links", () => {
  it("renders website, Glassdoor, LinkedIn and Crunchbase links on each card, in a new tab", async () => {
    mockMatches([scored({ id: "a", title: "Engineer", company: "acme-corp" })]);
    renderMatches();

    // The label uses the normalized display name ("Acme Corp"), not the raw slug ("acme-corp").
    const website = await screen.findByRole("link", { name: /website — search for Acme Corp/i });
    expect(website).toHaveAttribute("target", "_blank");
    expect(website).toHaveAttribute("rel", "noreferrer");

    for (const label of [/glassdoor/i, /linkedin/i, /crunchbase/i]) {
      const link = screen.getByRole("link", { name: label });
      expect(link).toHaveAttribute("target", "_blank");
      expect(link.getAttribute("href")).toMatch(/^https:\/\//);
    }
  });

  it("marks the decorative icons as aria-hidden so only the link label is announced", async () => {
    mockMatches([scored({ id: "a", title: "Engineer", company: "acme-corp" })]);
    renderMatches();

    const website = await screen.findByRole("link", { name: /website — search for Acme Corp/i });
    expect(website.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});

describe("Matches empty state", () => {
  // Answers the latest-scan request with `latestScan` and everything else with an empty list.
  function mockEmpty(latestScan: unknown) {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          json: () => Promise.resolve(url.includes("/api/scans/latest") ? latestScan : []),
        }),
      ),
    );
  }

  it("points a user who has never scanned to their first scan", async () => {
    mockEmpty(null);
    renderMatches();

    const link = await screen.findByRole("link", { name: /run your first scan/i });
    expect(link).toHaveAttribute("href", "#home");
  });

  it("suggests a lower score when the default floor hides everything", async () => {
    mockMatches([]);
    renderMatches();

    await waitFor(() =>
      expect(screen.getByText(/no matches at the default filters/i)).toBeInTheDocument(),
    );
  });

  it("tells the user to loosen filters when a filter hides everything", async () => {
    mockMatches([]);
    renderMatches();

    fireEvent.click(await screen.findByLabelText(/remote only/i));

    await waitFor(() =>
      expect(
        screen.getByText(/lowering the minimum score or clearing filters/i),
      ).toBeInTheDocument(),
    );
  });
});

describe("Matches pagination", () => {
  function manySeeds(count: number): PostingSeed[] {
    return Array.from({ length: count }, (_, i) => ({
      id: `p${i}`,
      title: `Posting Number ${i}`,
      company: "Acme",
    }));
  }

  it("renders only the first page and offers Show more for a large result set", async () => {
    mockMatches(manySeeds(120).map(scored));
    renderMatches();

    await screen.findByText(/Posting Number 0/);
    expect(screen.queryByText(/Posting Number 49/)).toBeInTheDocument();
    expect(screen.queryByText(/Posting Number 50/)).not.toBeInTheDocument();

    expect(screen.getByText(/Showing/)).toHaveTextContent("Showing 50 of 120 matches");
    expect(screen.getByRole("button", { name: /show more \(70 remaining\)/i })).toBeInTheDocument();
  });

  it("reveals another page per click and removes the button once everything is shown", async () => {
    mockMatches(manySeeds(120).map(scored));
    renderMatches();

    await screen.findByText(/Posting Number 0/);
    fireEvent.click(screen.getByRole("button", { name: /show more/i }));

    await waitFor(() => expect(screen.getByText(/Posting Number 99/)).toBeInTheDocument());
    expect(screen.queryByText(/Posting Number 100/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /show more/i }));

    await waitFor(() => expect(screen.getByText(/Posting Number 119/)).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /show more/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Showing/)).toHaveTextContent("Showing 120 matches");
  });

  it("does not show a Show more button when the result set fits in one page", async () => {
    mockMatches(manySeeds(10).map(scored));
    renderMatches();

    await screen.findByText(/Posting Number 0/);
    expect(screen.queryByRole("button", { name: /show more/i })).not.toBeInTheDocument();
  });

  it("resets back to the first page when a filter changes the query", async () => {
    mockSearchableMatches(manySeeds(120));
    renderMatches();

    await screen.findByText(/Posting Number 0/);
    fireEvent.click(screen.getByRole("button", { name: /show more/i }));
    await waitFor(() => expect(screen.getByText(/Posting Number 99/)).toBeInTheDocument());

    const remoteOnly = screen.getByLabelText(/remote only/i);
    fireEvent.click(remoteOnly);

    await waitFor(() =>
      expect(screen.getByText(/Showing/)).toHaveTextContent("Showing 50 of 120 matches"),
    );
    expect(screen.queryByText(/Posting Number 99/)).not.toBeInTheDocument();
  });
});

describe("Matches clear filters", () => {
  it("hides the clear-filters control while every filter is at its default", async () => {
    mockMatches([scored({ id: "a", title: "Staff Platform Engineer", company: "Acme" })]);
    renderMatches();

    await screen.findByText(/Staff Platform Engineer/);
    expect(screen.queryByRole("button", { name: /clear filters/i })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/minimum score/i), { target: { value: "0" } });
    expect(await screen.findByRole("button", { name: /clear filters/i })).toBeInTheDocument();
  });

  it("resets search, score, and remote-only back to defaults in one click", async () => {
    mockSearchableMatches([
      { id: "a", title: "Staff Platform Engineer", company: "Acme" },
      { id: "b", title: "Frontend Engineer", company: "Globex" },
    ]);
    renderMatches();

    await screen.findByText(/Staff Platform Engineer/);

    const box = screen.getByLabelText(/search matches/i);
    fireEvent.change(box, { target: { value: "Globex" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() =>
      expect(screen.queryByText(/Staff Platform Engineer/)).not.toBeInTheDocument(),
    );

    const remoteOnly = screen.getByLabelText(/remote only/i);
    fireEvent.click(remoteOnly);

    const clearButton = await screen.findByRole("button", { name: /clear filters/i });
    fireEvent.click(clearButton);

    await waitFor(() => expect(screen.getByText(/Staff Platform Engineer/)).toBeInTheDocument());
    expect(screen.getByText(/Frontend Engineer/)).toBeInTheDocument();
    expect(box).toHaveValue("");
    expect(remoteOnly).not.toBeChecked();
    // Everything is back at its default, so there's nothing left to clear.
    expect(screen.queryByRole("button", { name: /clear filters/i })).not.toBeInTheDocument();
  });
});

describe("Matches applied overwrites saved", () => {
  it("marks applied immediately when the posting isn't saved", async () => {
    mockMatchesWithActions([{ id: "a", title: "Staff Platform Engineer", company: "Acme" }]);
    renderMatches();

    const markApplied = await screen.findByRole("button", { name: "Mark applied" });
    fireEvent.click(markApplied);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Applied$/ })).toBeInTheDocument(),
    );
    expect(screen.queryByText(/this will replace saved/i)).not.toBeInTheDocument();
  });

  it("arms a confirm step instead of applying immediately when the posting is saved", async () => {
    mockMatchesWithActions([{ id: "a", title: "Staff Platform Engineer", company: "Acme" }]);
    renderMatches();

    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Saved$/ })).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Mark applied" }));

    expect(screen.getByText(/this will replace saved/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Applied$/ })).not.toBeInTheDocument();
    // The saved state is untouched until the user actually confirms.
    expect(screen.getByRole("button", { name: /^Saved$/ })).toBeInTheDocument();
  });

  it("applies and drops the saved state once the overwrite is confirmed", async () => {
    mockMatchesWithActions([{ id: "a", title: "Staff Platform Engineer", company: "Acme" }]);
    renderMatches();

    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Saved$/ })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mark applied" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Applied$/ })).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("backs out without applying when the confirm step is cancelled", async () => {
    mockMatchesWithActions([{ id: "a", title: "Staff Platform Engineer", company: "Acme" }]);
    renderMatches();

    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Saved$/ })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mark applied" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("button", { name: /^Saved$/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark applied" })).toBeInTheDocument();
    expect(screen.queryByText(/this will replace saved/i)).not.toBeInTheDocument();
  });
});

describe("Matches expired postings", () => {
  it("carries a non-color signal (accessible label) beyond the dimming class", async () => {
    mockMatches([{ ...scored({ id: "a", title: "Stale Role", company: "Acme" }), expired: true }]);
    renderMatches();

    await screen.findByText(/Stale Role/);

    // The badge must expose an accessible name announcing expiry, not just visible dimmed text.
    const badge = screen.getByRole("note", { name: /this role has expired/i });
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveTextContent(/expired/i);
  });
});

describe("Matches count header", () => {
  const solo: PostingSeed = { id: "a", title: "Staff Platform Engineer", company: "Acme" };
  const seeds: PostingSeed[] = [solo, { id: "b", title: "Frontend Engineer", company: "Globex" }];

  it("shows the number of matches in the current view", async () => {
    mockMatches(seeds.map(scored));
    renderMatches();

    await waitFor(() =>
      expect(screen.getByText(/Showing/)).toHaveTextContent(`Showing ${seeds.length} matches`),
    );
    expect(screen.getByText(/Showing/)).not.toHaveTextContent(/current filters/);
  });

  it("uses the singular noun for a single match", async () => {
    mockMatches([scored(solo)]);
    renderMatches();

    await waitFor(() => expect(screen.getByText(/Showing/)).toHaveTextContent(/1 match\b/));
    expect(screen.queryByText(/1 matches/)).not.toBeInTheDocument();
  });

  it("omits the count header when there are no matches", async () => {
    mockMatches([]);
    renderMatches();

    await waitFor(() =>
      expect(screen.getByText(/no matches at the default filters/i)).toBeInTheDocument(),
    );
    expect(screen.queryByText(/Showing/)).not.toBeInTheDocument();
  });
});

describe("Matches country filter count", () => {
  // Selecting "Germany" also returns unknown-country postings (the server never silently drops
  // them, per repository.ts), so the aggregate count should call that split out.
  const withCountry: PostingSeed = {
    id: "a",
    title: "Berlin Engineer",
    company: "Acme",
    country: "Germany",
  };
  const unknownCountry: PostingSeed = { id: "b", title: "Remote Engineer", company: "Globex" };

  it("appends an unknown-location count once a country filter is applied", async () => {
    mockCountryFilterableMatches([withCountry, unknownCountry]);
    renderMatches();

    // The dropdown only lists countries already seen, so this shows up once the unfiltered
    // query returns "Germany" from the seed above.
    const select = await screen.findByLabelText(/country/i);
    fireEvent.change(select, { target: { value: "Germany" } });

    await waitFor(() =>
      expect(screen.getByText(/Showing/)).toHaveTextContent(
        "Showing 2 matches at the current filters (1 with unknown location)",
      ),
    );
  });

  it("omits the unknown-location count when no country filter is applied", async () => {
    mockCountryFilterableMatches([withCountry, unknownCountry]);
    renderMatches();

    await waitFor(() => expect(screen.getByText(/Showing/)).toHaveTextContent("Showing 2 matches"));
    expect(screen.queryByText(/unknown location/i)).not.toBeInTheDocument();
  });

  it("omits the unknown-location count when every result has a confirmed country", async () => {
    mockCountryFilterableMatches([withCountry]);
    renderMatches();

    const select = await screen.findByLabelText(/country/i);
    fireEvent.change(select, { target: { value: "Germany" } });

    await waitFor(() =>
      expect(screen.getByText(/Showing/)).toHaveTextContent(
        "Showing 1 match at the current filters",
      ),
    );
    expect(screen.queryByText(/unknown location/i)).not.toBeInTheDocument();
  });
});

describe("Matches licenses", () => {
  const unlicensed = {
    ...scored({ id: "ca", title: "Virtual Care Technician", company: "Acme" }),
    license: {
      requirement: { jurisdictions: ["California"], anyJurisdiction: false, compact: false },
      status: "unmet",
      description: "a license in California",
    },
  };

  /** Serves a profile with credentials and records each matches request URL. */
  function mockLicensed() {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        urls.push(url);
        const body = url.startsWith("/api/profile")
          ? {
              skills: [],
              roleKeywords: [],
              categories: [],
              credentials: [{ name: "CVT", jurisdictions: ["Ohio"] }],
            }
          : new URL(url, "http://localhost").searchParams.get("hideUnlicensed")
            ? []
            : [unlicensed];
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          json: () => Promise.resolve(body),
        });
      }),
    );
    return urls;
  }

  it("tags a match that needs a license the user doesn't hold", async () => {
    mockLicensed();
    renderMatches();
    expect(await screen.findByText("Needs a license in California")).toBeInTheDocument();
  });

  it("hides unlicensed matches when the filter is on", async () => {
    const urls = mockLicensed();
    renderMatches();
    fireEvent.click(await screen.findByLabelText("Hide roles I'm not licensed for"));
    await waitFor(() => expect(urls.some((u) => u.includes("hideUnlicensed=true"))).toBe(true));
  });

  it("doesn't offer the filter to a user without licenses", async () => {
    mockMatches([scored({ id: "a", title: "Engineer", company: "Acme" })]);
    renderMatches();
    expect(await screen.findByText("Engineer")).toBeInTheDocument();
    expect(screen.queryByLabelText("Hide roles I'm not licensed for")).not.toBeInTheDocument();
  });
});

describe("Matches clear filters — licenses", () => {
  it("unticks the license filter too", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          json: () =>
            Promise.resolve(
              url.startsWith("/api/profile")
                ? {
                    skills: [],
                    roleKeywords: [],
                    categories: [],
                    credentials: [{ name: "License", jurisdictions: ["Ohio"] }],
                  }
                : [],
            ),
        }),
      ),
    );
    renderMatches();

    const box = await screen.findByLabelText("Hide roles I'm not licensed for");
    fireEvent.click(box);
    fireEvent.click(await screen.findByRole("button", { name: /clear filters/i }));
    expect(box).not.toBeChecked();
  });
});

describe("Matches cards", () => {
  it("shows the company's display name and when the role was posted", async () => {
    const seed = scored({ id: "a", title: "Engineer", company: "acme-corp" });
    const postedAt = new Date(Date.now() - 3 * 86_400_000).toISOString();
    mockMatches([{ ...seed, posting: { ...seed.posting, postedAt } }]);
    renderMatches();

    await screen.findByText("Engineer");
    expect(screen.getByText(/^Acme Corp/)).toBeInTheDocument();
    expect(screen.queryByText(/acme-corp/)).not.toBeInTheDocument();
    expect(screen.getByText(/Posted 3 days ago/)).toHaveAttribute("datetime", postedAt);
  });

  it("leaves out the posted line when the board gave no date", async () => {
    mockMatches([scored({ id: "a", title: "Engineer", company: "Acme" })]);
    renderMatches();

    await screen.findByText("Engineer");
    expect(screen.queryByText(/Posted/)).not.toBeInTheDocument();
  });

  it("dims only the score and title of an expired card", async () => {
    mockMatches([{ ...scored({ id: "a", title: "Stale Role", company: "Acme" }), expired: true }]);
    renderMatches();

    const title = await screen.findByText("Stale Role");
    expect(title).toHaveClass("opacity-60");
    expect(title.closest("li")).not.toHaveClass("opacity-60");
  });

  it("uses a different icon for Glassdoor than the Save star", async () => {
    mockMatches([scored({ id: "a", title: "Engineer", company: "Acme" })]);
    renderMatches();

    const glassdoor = await screen.findByRole("link", { name: /glassdoor/i });
    expect(glassdoor.querySelector("svg")).not.toHaveClass("lucide-star");
  });
});

describe("Matches refresh errors", () => {
  it("keeps the last results and offers a retry when a refresh fails", async () => {
    let fail = false;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (fail && url.startsWith("/api/matches")) {
          return Promise.resolve({
            ok: false,
            status: 500,
            statusText: "Server Error",
            json: () => Promise.resolve({ error: "database is locked" }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          json: () =>
            Promise.resolve([
              scored({ id: "a", title: "Staff Platform Engineer", company: "Acme" }),
            ]),
        });
      }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <Matches />
      </QueryClientProvider>,
    );

    await screen.findByText(/Staff Platform Engineer/);
    // A refresh of the same list fails (e.g. after an action, while the server is down).
    fail = true;
    await client.refetchQueries({ queryKey: ["matches"] });

    expect(await screen.findByText(/couldn't refresh matches/i)).toBeInTheDocument();
    expect(screen.getByText(/Staff Platform Engineer/)).toBeInTheDocument();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() =>
      expect(screen.queryByText(/couldn't refresh matches/i)).not.toBeInTheDocument(),
    );
  });

  it("shows the error with a retry when there's nothing to fall back on", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 500,
          statusText: "Server Error",
          json: () => Promise.resolve({ error: "database is locked" }),
        }),
      ),
    );
    renderMatches();

    expect(await screen.findByText(/something went wrong/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});

describe("Matches request count", () => {
  it("doesn't query a slider value that Clear filters overrode before it settled", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        urls.push(url);
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          json: () =>
            Promise.resolve([
              scored({ id: "a", title: "Staff Platform Engineer", company: "Acme" }),
            ]),
        });
      }),
    );
    renderMatches();
    await screen.findByText(/Staff Platform Engineer/);

    const slider = screen.getByLabelText(/minimum score/i);
    fireEvent.change(slider, { target: { value: "0" } });
    const clear = await screen.findByRole("button", { name: /clear filters/i });
    // Move the slider again, then clear before that move settles.
    fireEvent.change(slider, { target: { value: "20" } });
    fireEvent.click(clear);
    // Wait past the debounce: the pending slider value must not fire a request of its own.
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(urls.some((u) => u.includes("minScore=20"))).toBe(false);
    expect(slider).toHaveValue("50");
  });
});
