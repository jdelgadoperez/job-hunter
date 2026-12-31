import { describe, expect, it } from "vitest";
import {
  activeSkills,
  fieldPack,
  includedPacks,
  isPackActive,
  MIN_SKILLS_PER_AREA,
  packPromptFields,
  packStatuses,
  parsePackModes,
  serializePackModes,
  skillAreas,
  suggestPacks,
} from "./field-packs";

const SKILLS = [
  { name: "typescript", category: "engineering" },
  { name: "kubernetes", category: "engineering" },
  { name: "roadmapping", category: "product" },
  { name: "prd", category: "product" },
  { name: "venipuncture", category: "veterinary" },
  { name: "veterinary anesthesia", category: "veterinary" },
  { name: "knitting", category: "crafts" },
];
const CATEGORIES = new Map(SKILLS.map((s) => [s.name, s.category]));

describe("parsePackModes / serializePackModes", () => {
  it("reads a JSON object of modes, dropping auto and anything malformed", () => {
    expect(
      parsePackModes('{"engineering":"exclude","veterinary":"include","product":"auto","x":"on"}'),
    ).toEqual({ engineering: "exclude", veterinary: "include" });
  });

  it.each([undefined, "", "not json", "[]", "null", '"include"'])(
    "treats %j as no modes",
    (raw) => {
      expect(parsePackModes(raw)).toEqual({});
    },
  );

  it("serializes sorted, without auto entries, and round-trips", () => {
    const raw = serializePackModes({ veterinary: "include", data: "auto", engineering: "exclude" });
    expect(raw).toBe('{"engineering":"exclude","veterinary":"include"}');
    expect(parsePackModes(raw)).toEqual({ engineering: "exclude", veterinary: "include" });
  });
});

describe("isPackActive / activeSkills", () => {
  it("keeps core packs on and opt-in packs off by default", () => {
    expect(isPackActive("engineering", {})).toBe(true);
    expect(isPackActive("veterinary", {})).toBe(false);
    expect(isPackActive("crafts", {})).toBe(true); // an unknown category is a core pack
  });

  it("follows include and exclude", () => {
    expect(isPackActive("veterinary", { veterinary: "include" })).toBe(true);
    expect(isPackActive("engineering", { engineering: "exclude" })).toBe(false);
  });

  it("filters the dictionary to active packs", () => {
    expect(activeSkills(SKILLS, { product: "exclude" }).map((s) => s.name)).toEqual([
      "typescript",
      "kubernetes",
      "knitting",
    ]);
  });

  it("labels unknown categories with their own name", () => {
    expect(fieldPack("crafts")).toEqual({ id: "crafts", label: "crafts", optIn: false });
    expect(fieldPack("veterinary").optIn).toBe(true);
    expect(fieldPack("nonprofit").optIn).toBe(true);
  });
});

describe("skillAreas", () => {
  it("infers areas with at least MIN_SKILLS_PER_AREA profile skills", () => {
    expect(MIN_SKILLS_PER_AREA).toBe(2);
    expect(skillAreas(["typescript", "kubernetes", "prd"], CATEGORIES)).toEqual(
      new Set(["engineering"]),
    );
  });

  it("adds included packs even without profile skills", () => {
    expect(
      skillAreas(["typescript", "kubernetes"], CATEGORIES, includedPacks({ product: "include" })),
    ).toEqual(new Set(["engineering", "product"]));
  });

  it("returns undefined without category data or areas", () => {
    expect(skillAreas(["typescript"], new Map())).toBeUndefined();
    expect(skillAreas(["typescript"], CATEGORIES)).toBeUndefined();
  });
});

describe("packStatuses", () => {
  const byId = (statuses: ReturnType<typeof packStatuses>) =>
    Object.fromEntries(statuses.map((s) => [s.id, s]));

  it("explains each pack: inferred, available, off, included, excluded", () => {
    const statuses = byId(
      packStatuses({
        skills: SKILLS,
        profileSkills: ["typescript", "kubernetes", "prd"],
        modes: { data: "include", crafts: "exclude" },
      }),
    );
    expect(statuses.engineering).toMatchObject({
      reason: "inferred",
      area: true,
      active: true,
      skillCount: 2,
      profileSkillCount: 2,
    });
    expect(statuses.product).toMatchObject({ reason: "available", area: false, active: true });
    expect(statuses.veterinary).toMatchObject({ reason: "off", area: false, active: false });
    expect(statuses.data).toMatchObject({ reason: "included", area: true, skillCount: 0 });
    expect(statuses.crafts).toMatchObject({ reason: "excluded", active: false, label: "crafts" });
  });

  it("lists known packs in registry order, then other categories by name", () => {
    const ids = packStatuses({ skills: SKILLS, profileSkills: [], modes: {} }).map((s) => s.id);
    expect(ids.slice(0, 2)).toEqual(["engineering", "data"]);
    expect(ids.at(-1)).toBe("crafts");
  });

  it("doesn't count an excluded pack's skills toward the profile", () => {
    const statuses = byId(
      packStatuses({
        skills: SKILLS,
        profileSkills: ["typescript", "kubernetes"],
        modes: { engineering: "exclude" },
      }),
    );
    expect(statuses.engineering).toMatchObject({ area: false, profileSkillCount: 0 });
  });
});

describe("suggestPacks", () => {
  it("suggests an off opt-in pack once the resume has enough of its skills", () => {
    expect(suggestPacks(["venipuncture", "veterinary anesthesia", "prd"], CATEGORIES, {})).toEqual([
      { pack: "veterinary", skills: ["venipuncture", "veterinary anesthesia"] },
    ]);
  });

  it("skips packs that are already on, excluded, or below the threshold", () => {
    const found = ["venipuncture", "veterinary anesthesia"];
    expect(suggestPacks(found, CATEGORIES, { veterinary: "include" })).toEqual([]);
    expect(suggestPacks(found, CATEGORIES, { veterinary: "exclude" })).toEqual([]);
    expect(suggestPacks(["venipuncture"], CATEGORIES, {})).toEqual([]);
  });
});

describe("packPromptFields", () => {
  it("lists area labels and excluded labels", () => {
    const statuses = packStatuses({
      skills: SKILLS,
      profileSkills: ["typescript", "kubernetes"],
      modes: { product: "exclude" },
    });
    expect(packPromptFields(statuses)).toEqual({
      areas: ["Software engineering"],
      excluded: ["Product management"],
    });
  });
});
