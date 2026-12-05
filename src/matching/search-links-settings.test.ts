import type { SkillProfile } from "@app/domain/types";
import { describe, expect, it } from "vitest";
import { searchLinksView } from "./search-links-settings";

const settings = (values: Record<string, string>) => ({ getSetting: (k: string) => values[k] });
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
});
