import { describe, expect, it } from "vitest";
import { canonicalJobUrl, makePostingId } from "./posting-id";

const base = { source: "greenhouse", title: "Engineer", url: "https://example.com/jobs/1" };

describe("makePostingId", () => {
  it("is a stable 16-char lowercase hex string", () => {
    expect(makePostingId(base)).toBe(makePostingId({ ...base }));
    expect(makePostingId(base)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("keys a board posting on its URL alone, so a title edit keeps the posting", () => {
    expect(makePostingId({ ...base, title: "Senior Engineer" })).toBe(makePostingId(base));
    expect(makePostingId({ ...base, url: "https://example.com/jobs/2" })).not.toBe(
      makePostingId(base),
    );
  });

  it("keeps the title for sources whose URLs can be shared", () => {
    for (const source of ["browser", "job-board-feed:example.com:abcd1234"]) {
      const page = { source, title: "Engineer", url: "https://example.com/careers" };
      expect(makePostingId({ ...page, title: "Designer" })).not.toBe(makePostingId(page));
      // Whitespace and case in the title don't make a new posting.
      expect(makePostingId({ ...page, title: "  engineer " })).toBe(makePostingId(page));
    }
  });

  it("keeps the title when the URL isn't one, so two such jobs stay apart", () => {
    expect(makePostingId({ ...base, url: "" })).not.toBe(
      makePostingId({ ...base, url: "", title: "Designer" }),
    );
  });

  it("gives the same job the same id from different URL spellings", () => {
    const id = makePostingId(base);
    for (const url of [
      "https://www.Example.com/jobs/1/",
      "http://example.com/jobs/1#apply",
      "https://example.com/jobs/1?utm_source=x&gh_src=y&ccuid=",
    ]) {
      expect(makePostingId({ ...base, url })).toBe(id);
    }
  });
});

describe("canonicalJobUrl", () => {
  it("keeps query parameters that can identify the job, sorted", () => {
    expect(canonicalJobUrl("https://acme.com/careers?gh_jid=42&b=2&utm_medium=x")).toBe(
      "https://acme.com/careers?b=2&gh_jid=42",
    );
  });

  it("treats Greenhouse's board hosts as one", () => {
    expect(canonicalJobUrl("https://job-boards.greenhouse.io/acme/jobs/1")).toBe(
      canonicalJobUrl("https://boards.greenhouse.io/acme/jobs/1"),
    );
  });

  it("cuts a Workday job URL down to its site and requisition id", () => {
    const a =
      "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Senior-Engineer_R-123";
    const b = "https://acme.wd5.myworkdayjobs.com/External/job/Remote-USA/Staff-Engineer_R-123";
    expect(canonicalJobUrl(a)).toBe("https://acme.wd5.myworkdayjobs.com/external/job/r-123");
    expect(canonicalJobUrl(b)).toBe(canonicalJobUrl(a));
    // The longer myworkdaysite.com layout too.
    expect(
      canonicalJobUrl("https://wd3.myworkdaysite.com/recruiting/acme/Careers/job/NYC/Analyst_JR9"),
    ).toBe("https://wd3.myworkdaysite.com/recruiting/acme/careers/job/jr9");
    // The site's spelling doesn't matter.
    expect(
      canonicalJobUrl("https://acme.wd5.myworkdayjobs.com/external/job/Austin-TX/Engineer_R-123"),
    ).toBe(canonicalJobUrl(a));
    // A title that merely contains an underscore isn't a requisition id.
    const plain = "https://acme.wd5.myworkdayjobs.com/External/job/NYC/Senior_Engineer";
    expect(canonicalJobUrl(plain)).toBe(plain);
  });

  it("drops the title slug from a SmartRecruiters job URL", () => {
    expect(
      canonicalJobUrl("https://jobs.smartrecruiters.com/Acme/744000012345-senior-engineer"),
    ).toBe("https://jobs.smartrecruiters.com/acme/744000012345");
  });

  it("drops the title slug from a Breezy job URL", () => {
    expect(canonicalJobUrl("https://acme.breezy.hr/p/f8c11af9a80e-senior-engineer")).toBe(
      "https://acme.breezy.hr/p/f8c11af9a80e",
    );
  });

  it("keeps the path's case, since some job ids are case-sensitive", () => {
    expect(canonicalJobUrl("https://acme.com/jobs/aB3x")).not.toBe(
      canonicalJobUrl("https://acme.com/jobs/Ab3X"),
    );
  });

  it("keeps the EU Greenhouse host apart", () => {
    expect(canonicalJobUrl("https://boards.eu.greenhouse.io/acme/jobs/1")).toBe(
      "https://boards.eu.greenhouse.io/acme/jobs/1",
    );
  });

  it("is undefined for something that isn't an http(s) URL", () => {
    expect(canonicalJobUrl("  Not A URL ")).toBeUndefined();
    expect(canonicalJobUrl("mailto:jobs@acme.com")).toBeUndefined();
  });
});
