import type { SkillProfile } from "@app/domain/types";
import { describe, expect, it } from "vitest";
import { searchLinksView } from "./search-links-settings";

const SKILLS = [
  { name: "curriculum design", category: "education" },
  { name: "lesson planning", category: "education" },
  { name: "typescript", category: "engineering" },
  { name: "kubernetes", category: "engineering" },
];
const settings = (values: Record<string, string>) => ({
  getSetting: (k: string) => values[k],
  listSkills: () => SKILLS,
});
const ids = (view: { links: { id: string }[] }) => view.links.map((l) => l.id);
const profile = { roleKeywords: ["veterinary technician", "vet tech"] } as unknown as SkillProfile;

describe("searchLinksView", () => {
  it("defaults to the first role keyword and the remote-only setting", () => {
    const view = searchLinksView(
      settings({
        remoteOnly: "true",
        homeCountry: "US",
        searchLinksOpened: '{"linkedin":"2026-12-05T03:00:00.000Z"}',
      }),
      profile,
    );
    expect(view).toMatchObject({
      keywords: ["veterinary technician", "vet tech"],
      keyword: "veterinary technician",
      remote: true,
    });
    const linkedin = view.links.find((l) => l.id === "linkedin");
    expect(linkedin?.lastOpened).toBe("2026-12-05T03:00:00.000Z");
    expect(new URL(linkedin?.url ?? "").searchParams.get("keywords")).toBe("veterinary technician");
    expect(view.links.find((l) => l.id === "indeed")?.lastOpened).toBeUndefined();
  });

  it("takes overrides, and works with no profile", () => {
    const view = searchLinksView(settings({ remoteOnly: "true" }), undefined, {
      keyword: " analyst ",
      remote: false,
    });
    expect(view).toMatchObject({ keywords: [], keyword: "analyst", remote: false });
    const cleared = searchLinksView(settings({}), profile, { keyword: "  " });
    expect(cleared.keyword).toBe("");
    expect(cleared.links.every((l) => !l.applied.includes("keyword"))).toBe(true);
  });

  it("shows a pack's boards only in the user's pack areas, not every active pack", () => {
    const engineer = {
      roleKeywords: ["software engineer"],
      skills: ["typescript", "kubernetes"],
    } as unknown as SkillProfile;
    // Education is a core pack, so it's active for everyone; an engineer still doesn't get its boards.
    expect(ids(searchLinksView(settings({}), engineer))).not.toContain("chronicle");

    const teacher = {
      roleKeywords: ["professor"],
      skills: ["curriculum design", "lesson planning"],
    } as unknown as SkillProfile;
    expect(ids(searchLinksView(settings({}), teacher))).toContain("chronicle");

    // Idealist comes with the nonprofit pack, which is off until the user includes it.
    expect(ids(searchLinksView(settings({}), engineer))).not.toContain("idealist");
    const nonprofit = searchLinksView(
      settings({ fieldPacks: '{"nonprofit":"include"}' }),
      engineer,
    );
    expect(ids(nonprofit)).toContain("idealist");

    // Including the pack by hand counts too, even without its skills.
    const included = searchLinksView(settings({ fieldPacks: '{"education":"include"}' }), engineer);
    expect(ids(included)).toContain("chronicle");
  });
});
