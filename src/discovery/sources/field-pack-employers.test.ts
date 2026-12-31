import { FIELD_PACKS } from "@app/domain/field-packs";
import { FIELD_PACKS_SETTING } from "@app/matching/settings-keys";
import { FakeFetcher } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { resolveAts } from "../resolve-ats";
import {
  FieldPackEmployersSource,
  PACK_EMPLOYERS,
  type PackEmployerList,
} from "./field-pack-employers";
import type { LeadSourceDeps } from "./types";

function deps(fieldPacks?: string): LeadSourceDeps {
  return {
    fetcher: new FakeFetcher({}),
    settings: { getSetting: (key) => (key === FIELD_PACKS_SETTING ? fieldPacks : undefined) },
    sharedViewReader: { read: async () => ({}) } as unknown as LeadSourceDeps["sharedViewReader"],
    shareUrl: "",
  };
}

const list: PackEmployerList = {
  version: 1,
  packs: {
    veterinary: [{ company: "Vet Co", careersUrl: "https://job-boards.greenhouse.io/vetco" }],
    healthcare: [{ company: "Clinic Co", careersUrl: "https://jobs.lever.co/clinicco" }],
  },
};

describe("FieldPackEmployersSource", () => {
  const vet = {
    company: "Vet Co",
    careersUrl: "https://job-boards.greenhouse.io/vetco",
    categories: ["Veterinary medicine"],
    expectsPostings: true,
  };
  const clinic = {
    company: "Clinic Co",
    careersUrl: "https://jobs.lever.co/clinicco",
    categories: ["Healthcare"],
    expectsPostings: true,
  };

  it("local scans get active packs only: core packs on auto, opt-in packs once included", async () => {
    const source = new FieldPackEmployersSource("active", list);
    expect((await source.fetch(deps())).leads).toEqual([clinic]);
    const included = await source.fetch(deps(JSON.stringify({ veterinary: "include" })));
    expect(included.leads).toEqual([vet, clinic]);
    const excluded = await source.fetch(
      deps(JSON.stringify({ veterinary: "include", healthcare: "exclude" })),
    );
    expect(excluded.leads).toEqual([vet]);
  });

  it("the hosted scanner gets every pack, whatever the settings", async () => {
    const source = new FieldPackEmployersSource("all", list);
    const { leads, warnings } = await source.fetch(deps(JSON.stringify({ healthcare: "exclude" })));
    expect(warnings).toEqual([]);
    expect(leads).toEqual([vet, clinic]);
  });
});

describe("bundled field-pack employer list", () => {
  const entries = Object.entries(PACK_EMPLOYERS.packs).flatMap(([pack, employers]) =>
    employers.map((employer) => ({ pack, ...employer })),
  );
  const packIds = new Set(FIELD_PACKS.map((p) => p.id));

  it("has entries, all under known field packs", () => {
    expect(entries.length).toBeGreaterThan(0);
    for (const { pack } of entries) expect(packIds.has(pack), pack).toBe(true);
  });

  it("uses careers URLs a supported ATS connector reads (never the browser fallback)", () => {
    for (const { company, careersUrl } of entries) {
      expect(resolveAts(careersUrl), `${company}: ${careersUrl}`).not.toBeNull();
    }
  });

  it("lists each employer once and names every one", () => {
    const urls = entries.map((e) => e.careersUrl.toLowerCase());
    expect(new Set(urls).size).toBe(urls.length);
    for (const { company } of entries) expect(company.trim()).not.toBe("");
  });

  it("keeps each pack's list sorted by company, so additions are easy to review", () => {
    for (const employers of Object.values(PACK_EMPLOYERS.packs)) {
      const names = employers.map((e) => e.company);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    }
  });
});
