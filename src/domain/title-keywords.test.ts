import { describe, expect, it } from "vitest";
import { titleHasKeyword } from "./title-keywords";

describe("titleHasKeyword", () => {
  it("matches whole words only", () => {
    expect(titleHasKeyword("Staff Engineer", "staff")).toBe(true);
    expect(titleHasKeyword("Staffing Coordinator", "staff")).toBe(false);
    expect(titleHasKeyword("Database Administrator", "data")).toBe(false);
  });

  it("ignores hyphens", () => {
    expect(titleHasKeyword("Senior Full-Stack Engineer", "full stack")).toBe(true);
    expect(titleHasKeyword("Back-end Developer", "backend")).toBe(true);
  });

  it("matches the other spellings of a keyword", () => {
    expect(titleHasKeyword("Sr. SRE, Platform", "senior")).toBe(true);
    expect(titleHasKeyword("Sr. SRE, Platform", "site reliability")).toBe(true);
    expect(titleHasKeyword("Back End Developer", "backend")).toBe(true);
    expect(titleHasKeyword("ML Engineer", "machine learning")).toBe(true);
    expect(titleHasKeyword("iOS Engineer", "mobile")).toBe(true);
    expect(titleHasKeyword("Fullstack Developer", "full stack")).toBe(true);
  });
});
