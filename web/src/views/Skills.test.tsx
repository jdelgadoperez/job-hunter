import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Skills } from "./Skills";

/** Serves the profile + dictionary and records each PUT to the role-keywords endpoint. */
function mockApi(roleKeywords: string[], suggestedRoleKeywords?: string[]) {
  const puts: unknown[] = [];
  let profile = {
    skills: ["typescript"],
    roleKeywords,
    categories: [] as string[],
    ...(suggestedRoleKeywords ? { suggestedRoleKeywords } : {}),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      let body: unknown = profile;
      if (url.endsWith("/api/skills")) body = [];
      if (url.endsWith("/api/profile/role-keywords") && init?.method === "PUT") {
        const sent = JSON.parse(String(init.body)) as { roleKeywords: string[] };
        puts.push(sent);
        profile = { ...profile, roleKeywords: sent.roleKeywords };
        body = profile;
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        statusText: "OK",
        json: () => Promise.resolve(body),
      });
    }),
  );
  return puts;
}

function renderSkills() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return render(<Skills />, { wrapper });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Skills role keywords", () => {
  it("explains that titles don't count when there are no role keywords", async () => {
    mockApi([]);
    renderSkills();
    expect(await screen.findByText(/titles don't count toward the score/)).toBeInTheDocument();
  });

  it("adds and removes a role keyword", async () => {
    const puts = mockApi(["platform"]);
    renderSkills();
    await userEvent.type(await screen.findByLabelText("Role keyword"), "backend");
    const addButtons = screen.getAllByRole("button", { name: "Add" });
    await userEvent.click(addButtons[1] as HTMLElement);
    await waitFor(() => expect(puts.at(-1)).toEqual({ roleKeywords: ["platform", "backend"] }));

    await userEvent.click(await screen.findByRole("button", { name: "Remove platform" }));
    await waitFor(() => expect(puts.at(-1)).toEqual({ roleKeywords: ["backend"] }));
  });

  it("offers resume suggestions that aren't already keywords", async () => {
    const puts = mockApi(["platform"], ["platform", "backend", "staff"]);
    renderSkills();
    expect(
      await screen.findByRole("button", { name: "Add suggested keyword backend" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add suggested keyword platform" }),
    ).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Add suggested keyword staff" }));
    await waitFor(() => expect(puts.at(-1)).toEqual({ roleKeywords: ["platform", "staff"] }));
  });

  it("adds every new suggestion with Add all", async () => {
    const puts = mockApi(["platform"], ["platform", "backend", "staff"]);
    renderSkills();
    await userEvent.click(await screen.findByRole("button", { name: "Add all" }));
    await waitFor(() =>
      expect(puts.at(-1)).toEqual({ roleKeywords: ["platform", "backend", "staff"] }),
    );
  });
});
