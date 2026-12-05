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
      if (url.endsWith("/api/field-packs")) body = [];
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

const pack = (overrides: { id: string; label: string } & Record<string, unknown>) => ({
  optIn: false,
  mode: "auto",
  active: true,
  area: false,
  reason: "available",
  skillCount: 10,
  profileSkillCount: 0,
  ...overrides,
});

/** Serves field packs + a profile with a pack suggestion, and records each pack PUT. */
function mockFieldPacks() {
  const puts: { url: string; body: unknown }[] = [];
  let packs = [
    pack({
      id: "engineering",
      label: "Software engineering",
      area: true,
      reason: "inferred",
      profileSkillCount: 4,
    }),
    pack({
      id: "veterinary",
      label: "Veterinary medicine",
      optIn: true,
      active: false,
      reason: "off",
    }),
    pack({ id: "legal", label: "Legal", skillCount: 0 }),
  ];
  const profile = {
    skills: ["typescript"],
    roleKeywords: [],
    categories: [],
    fieldPackSuggestions: [{ pack: "veterinary", skills: ["venipuncture", "vtne"] }],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      let body: unknown = profile;
      if (url.endsWith("/api/skills") || url.endsWith("/api/skills/aliases")) body = [];
      if (url.endsWith("/api/field-packs")) body = packs;
      if (url.includes("/api/field-packs/") && init?.method === "PUT") {
        const sent = JSON.parse(String(init.body)) as { mode: string };
        puts.push({ url, body: sent });
        const id = url.split("/").at(-1);
        packs = packs.map((p) => (p.id === id ? { ...p, mode: sent.mode } : p));
        body = packs;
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

describe("Skills fields", () => {
  it("lists fields with skills and why each counts", async () => {
    mockFieldPacks();
    renderSkills();
    expect(await screen.findByText("Software engineering")).toBeInTheDocument();
    expect(screen.getByText(/One of your areas \(4 of your skills\)/)).toBeInTheDocument();
    expect(screen.getByText(/Off until you include it/)).toBeInTheDocument();
    // An empty field the user hasn't touched isn't listed.
    expect(screen.queryByText("Legal")).not.toBeInTheDocument();
  });

  it("changes a field's mode", async () => {
    const puts = mockFieldPacks();
    renderSkills();
    await userEvent.selectOptions(
      await screen.findByLabelText("Software engineering field"),
      "exclude",
    );
    await waitFor(() =>
      expect(puts.at(-1)).toEqual({
        url: "/api/field-packs/engineering",
        body: { mode: "exclude" },
      }),
    );
  });

  it("offers to include a field the resume suggests", async () => {
    const puts = mockFieldPacks();
    renderSkills();
    expect(await screen.findByText(/venipuncture, vtne/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Include Veterinary medicine" }));
    await waitFor(() =>
      expect(puts.at(-1)).toEqual({
        url: "/api/field-packs/veterinary",
        body: { mode: "include" },
      }),
    );
  });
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

type Call = { url: string; method: string; body: unknown };

/** A small in-memory server for the parser features: profile, dictionary and aliases. */
function mockParserApi(profileExtras: Record<string, unknown>) {
  const calls: Call[] = [];
  let profile: Record<string, unknown> = {
    skills: ["typescript"],
    roleKeywords: [],
    categories: [],
    ...profileExtras,
  };
  let skills = [{ name: "typescript", category: "engineering" }];
  let aliases = [{ alias: "ts", skill: "typescript" }];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const sent = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body: sent });
      let body: unknown = profile;
      let status = 200;
      if (url.endsWith("/api/skills/aliases")) {
        if (method === "POST") {
          if (!skills.some((s) => s.name === sent.skill)) {
            status = 400;
            body = { error: `"${sent.skill}" is not in the skill dictionary` };
          } else {
            aliases = [...aliases, { alias: sent.alias, skill: sent.skill }];
            body = aliases;
          }
        } else body = aliases;
      } else if (url.includes("/api/skills/aliases/")) {
        const alias = decodeURIComponent(url.split("/").pop() ?? "");
        aliases = aliases.filter((a) => a.alias !== alias);
        body = { removed: true };
      } else if (url.endsWith("/api/skills")) {
        if (method === "POST") skills = [...skills, { name: sent.name, category: sent.category }];
        body = skills;
      } else if (url.endsWith("/api/profile/skills")) {
        profile = { ...profile, skills: sent.skills };
        body = profile;
      }
      return Promise.resolve({
        ok: status < 400,
        status,
        statusText: status < 400 ? "OK" : "Bad Request",
        json: () => Promise.resolve(body),
      });
    }),
  );
  return calls;
}

describe("Skills resume parser features", () => {
  it("says which parser built the profile", async () => {
    mockParserApi({ parsedWith: "ai" });
    renderSkills();
    expect(await screen.findByText("Parsed with keywords + Claude.")).toBeInTheDocument();
  });

  it("offers unknown skills and adds one to the dictionary and the profile", async () => {
    const calls = mockParserApi({
      parsedWith: "keywords",
      unknownSkills: [{ name: "nestjs", category: "engineering" }, { name: "sequelize" }],
    });
    renderSkills();
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Add sequelize to the dictionary and your skills",
      }),
    );
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
        skills: ["typescript", "sequelize"],
      }),
    );
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      name: "sequelize",
      category: "other",
    });
    // Once known, it stops being offered.
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Add sequelize to the dictionary and your skills" }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole("button", { name: "Add nestjs to the dictionary and your skills" }),
    ).toBeInTheDocument();
  });

  it("lists, adds and removes aliases, and shows a rejected alias's error", async () => {
    const calls = mockParserApi({});
    renderSkills();
    expect(await screen.findByText("→ typescript")).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Alias"), "tsx");
    await userEvent.type(screen.getByLabelText("Means skill"), "typescript");
    const addButtons = screen.getAllByRole("button", { name: "Add" });
    await userEvent.click(addButtons.at(-1) as HTMLElement);
    expect(await screen.findByText("tsx")).toBeInTheDocument();
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({
      alias: "tsx",
      skill: "typescript",
    });

    await userEvent.click(screen.getByRole("button", { name: "Remove alias ts" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/aliases/ts"))).toBe(true),
    );

    await userEvent.type(screen.getByLabelText("Alias"), "k8s");
    await userEvent.type(screen.getByLabelText("Means skill"), "kubernetes");
    await userEvent.click(screen.getAllByRole("button", { name: "Add" }).at(-1) as HTMLElement);
    expect(await screen.findByText(/is not in the skill dictionary/)).toBeInTheDocument();
  });
});

describe("Skills licenses", () => {
  function mockLicenses() {
    const puts: unknown[] = [];
    let profile: Record<string, unknown> = {
      skills: [],
      roleKeywords: [],
      categories: [],
      suggestedCredentials: [{ name: "CVT", jurisdictions: ["Ohio"] }],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        let body: unknown = profile;
        if (url.endsWith("/api/skills") || url.endsWith("/api/skills/aliases")) body = [];
        if (url.endsWith("/api/profile/credentials") && init?.method === "PUT") {
          const sent = JSON.parse(String(init.body)) as { credentials: unknown };
          puts.push(sent);
          profile = { ...profile, credentials: sent.credentials, suggestedCredentials: undefined };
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

  it("adds a suggested license from the resume", async () => {
    const puts = mockLicenses();
    renderSkills();
    await userEvent.click(await screen.findByRole("button", { name: "Add license CVT (Ohio)" }));
    await waitFor(() =>
      expect(puts.at(-1)).toEqual({ credentials: [{ name: "CVT", jurisdictions: ["Ohio"] }] }),
    );
  });

  it("adds a license with comma-separated places", async () => {
    const puts = mockLicenses();
    renderSkills();
    await userEvent.type(await screen.findByLabelText("License name"), "RN");
    await userEvent.type(screen.getByLabelText("Where the license is valid"), "Texas, compact");
    const addButtons = screen.getAllByRole("button", { name: "Add" });
    await userEvent.click(addButtons[2] as HTMLElement);
    await waitFor(() =>
      expect(puts.at(-1)).toEqual({
        credentials: [{ name: "RN", jurisdictions: ["Texas", "compact"] }],
      }),
    );
  });
});
