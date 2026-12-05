import { describe, expect, it } from "vitest";
import { resumeDictionary } from "./resume-dictionary";

const base = {
  getSkillDictionary: () => ["typescript"],
  getSkillAliasMap: () => new Map<string, string>(),
};

describe("resumeDictionary", () => {
  it("uses the plain dictionary when the repo has no categories", () => {
    const dict = resumeDictionary(base);
    expect(dict.dictionary).toEqual(["typescript"]);
    expect(dict.suggestPacks("venipuncture, fluid therapy")).toEqual([]);
    expect(resumeDictionary({ ...base, listSkills: () => [] }).dictionary).toEqual(["typescript"]);
  });

  it("limits the dictionary to active packs and suggests off ones", () => {
    const dict = resumeDictionary({
      ...base,
      listSkills: () => [
        { name: "TypeScript", category: "engineering" },
        { name: "venipuncture", category: "veterinary" },
        { name: "fluid therapy", category: "veterinary" },
      ],
      getSetting: () => undefined,
    });
    expect(dict.dictionary).toEqual(["typescript"]);
    expect(dict.suggestPacks("Venipuncture and fluid therapy")).toEqual([
      { pack: "veterinary", skills: ["fluid therapy", "venipuncture"] },
    ]);
  });
});
