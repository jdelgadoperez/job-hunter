import { describe, expect, it } from "vitest";
import { titleHasKeyword, titleKeywordHits } from "./title-keywords";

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

describe("titleKeywordHits", () => {
  it("counts distinct focus keywords", () => {
    expect(titleKeywordHits("Senior Backend Platform Engineer", ["backend", "platform"])).toBe(2);
    expect(titleKeywordHits("Frontend Engineer", ["backend", "platform"])).toBe(0);
  });

  it("counts overlapping keywords once", () => {
    const keywords = ["platform", "platform engineer", "product platform"];
    expect(titleKeywordHits("Product Platform Engineer", keywords)).toBe(1);
  });

  it("gives seniority words no credit on their own", () => {
    expect(titleKeywordHits("Senior Account Executive", ["senior", "staff", "backend"])).toBe(0);
    expect(titleKeywordHits("Staff Backend Engineer", ["senior", "staff", "backend"])).toBe(2);
  });

  it("counts every occurrence span of a keyword", () => {
    expect(titleKeywordHits("Backend Engineer (Backend Platform)", ["backend"])).toBe(2);
  });
});

describe("title keywords beyond engineering", () => {
  it("matches product titles under their other spellings", () => {
    expect(titleHasKeyword("Director, Product Management", "product manager")).toBe(true);
    expect(titleHasKeyword("Product Lead, Payments", "product manager")).toBe(true);
    // "PM" alone is too ambiguous to alias: program and project managers use it too.
    expect(titleHasKeyword("Technical Program Manager (PM)", "product manager")).toBe(false);
    expect(titleHasKeyword("Product Marketing Manager", "product manager")).toBe(false);
    expect(titleHasKeyword("Senior UX Designer", "user experience")).toBe(true);
    expect(titleHasKeyword("Recruiting Coordinator", "recruiter")).toBe(true);
  });

  it("treats leadership levels as seniority in every field", () => {
    const keywords = ["director", "group", "associate", "head of", "vp", "product manager"];
    expect(titleKeywordHits("Director of Sales", keywords)).toBe(0);
    expect(titleKeywordHits("Head of Design", keywords)).toBe(0);
    expect(titleKeywordHits("Group Product Manager", keywords)).toBe(2);
    expect(titleKeywordHits("Associate Product Manager", keywords)).toBe(2);
    expect(titleKeywordHits("Director, Product Management", keywords)).toBe(2);
  });
});
