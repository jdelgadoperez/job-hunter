import { describe, expect, it } from "vitest";
import { findEmbeddedBoard, resolvePageBoard } from "./embedded-board";

/** The board an embed resolves to, as `source:token` (null when none). */
function board(html: string): string | null {
  const found = findEmbeddedBoard(html);
  return found ? `${found.connector.source}:${found.boardToken}` : null;
}

describe("findEmbeddedBoard", () => {
  it.each([
    [
      "Greenhouse embed script",
      `<div id="grnhse_app"></div><script src="https://boards.greenhouse.io/embed/job_board/js?for=acme"></script>`,
      "greenhouse:acme",
    ],
    [
      "Greenhouse iframe with HTML-escaped query",
      `<iframe src="https://job-boards.greenhouse.io/embed/job_board?for=acme&amp;b=https%3A%2F%2Facme.com"></iframe>`,
      "greenhouse:acme",
    ],
    [
      "Greenhouse job links",
      `<a href="https://boards.greenhouse.io/acme/jobs/1">A</a><a href="https://boards.greenhouse.io/acme/jobs/2">B</a>`,
      "greenhouse:acme",
    ],
    [
      "Greenhouse API call in JSON-escaped config",
      `<script>window.cfg = {"jobs":"https:\\/\\/boards-api.greenhouse.io\\/v1\\/boards\\/acme\\/jobs"}</script>`,
      "greenhouse:acme",
    ],
    [
      "Ashby embed",
      `<script src="https://jobs.ashbyhq.com/acme/embed?version=2"></script>`,
      "ashby:acme",
    ],
    [
      "Ashby API call",
      `fetch("https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true")`,
      "ashby:acme",
    ],
    ["Lever links", `<a href="https://jobs.lever.co/acme/abc-123">Apply</a>`, "lever:acme"],
    ["Lever API", `fetch('https://api.lever.co/v0/postings/acme?mode=json')`, "lever:acme"],
    ["Workable", `<a href="https://apply.workable.com/acme/">Jobs</a>`, "workable:acme"],
    [
      "Workable API",
      `fetch("https://apply.workable.com/api/v3/accounts/acme/jobs")`,
      "workable:acme",
    ],
    ["BambooHR", `<iframe src="https://acme.bamboohr.com/careers"></iframe>`, "bamboohr:acme"],
    ["Breezy", `<a href="https://acme.breezy.hr/">Openings</a>`, "breezy:acme"],
    ["Recruitee", `<a href="https://acme.recruitee.com/o/engineer">Role</a>`, "recruitee:acme"],
    ["Rippling", `<a href="https://ats.rippling.com/acme/jobs">Jobs</a>`, "rippling:acme"],
    [
      "SmartRecruiters API",
      `fetch("https://api.smartrecruiters.com/v1/companies/Acme1/postings")`,
      "smartrecruiters:Acme1",
    ],
    [
      "protocol-relative URL",
      `<script src="//boards.greenhouse.io/embed/job_board/js?for=acme"></script>`,
      "greenhouse:acme",
    ],
  ])("finds a %s", (_name, html, expected) => {
    expect(board(html)).toBe(expected);
  });

  it("reads a Workday job link as its site, not the job", () => {
    const html = `<a href="https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin/Engineer_R1">A</a>
      <a href="https://acme.wd5.myworkdayjobs.com/External">All jobs</a>
      <script>fetch("https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/jobs")</script>`;
    expect(board(html)).toBe("workday:https://acme.wd5.myworkdayjobs.com/External");
  });

  it("doesn't take a Workday site named like a locale for a locale", () => {
    expect(board(`<a href="https://acme.wd1.myworkdayjobs.com/us">Jobs</a>`)).toBe(
      "workday:https://acme.wd1.myworkdayjobs.com/us",
    );
    expect(
      board(`<a href="https://acme.wd1.myworkdayjobs.com/us/job/Remote/Nurse_R9">Job</a>`),
    ).toBe("workday:https://acme.wd1.myworkdayjobs.com/us");
  });

  it("reads a Workday locale only as a locale, and skips Workday subpaths", () => {
    expect(board(`<a href="https://acme.wd5.myworkdayjobs.com/en-US">Jobs</a>`)).toBeNull();
    expect(
      board(`<a href="https://acme.wd5.myworkdayjobs.com/en-US/login">Sign in</a>`),
    ).toBeNull();
    expect(
      board(`<a href="https://acme.wd1.myworkdayjobs.com/us/details/Engineer_R123">Job</a>`),
    ).toBe("workday:https://acme.wd1.myworkdayjobs.com/us");
  });

  it("reads URLs inside HTML-escaped JSON attributes", () => {
    expect(
      board(`<div data-props="{&quot;jobs&quot;:&quot;https://jobs.lever.co/acme&quot;}"></div>`),
    ).toBe("lever:acme");
  });

  it("reads a UKG link as its job board", () => {
    const html = `<a href="https://recruiting2.ultipro.com/ACM1000ACME/JobBoard/0f5a-11/OpportunityDetail?opportunityId=9">A</a>`;
    expect(board(html)).toBe("ukg:https://recruiting2.ultipro.com/ACM1000ACME/JobBoard/0f5a-11");
  });

  it("treats links to one board in different letter case as one board", () => {
    expect(
      board(
        `<a href="https://jobs.lever.co/Acme/1"></a><a href="https://jobs.lever.co/acme/2"></a>`,
      ),
    ).toBe("lever:Acme");
  });

  it("follows nothing when a page names more than one board", () => {
    expect(
      board(
        `<script src="https://boards.greenhouse.io/embed/job_board/js?for=acme"></script>
         <a href="https://jobs.lever.co/partner">Our partner is hiring</a>`,
      ),
    ).toBeNull();
    expect(
      board(
        `<a href="https://boards.greenhouse.io/acme"></a><a href="https://boards.greenhouse.io/other"></a>`,
      ),
    ).toBeNull();
  });

  it.each([
    [
      "the platform's marketing site",
      `<a href="https://www.greenhouse.io/">Powered by Greenhouse</a>`,
    ],
    ["the Ashby apex", `<a href="https://ashbyhq.com/">Powered by Ashby</a>`],
    ["an asset host", `<script src="https://app.ashbyhq.com/embed.js"></script>`],
    ["a Workable short link", `<a href="https://apply.workable.com/j/ABC123">Role</a>`],
    [
      "a Greenhouse embed with no board",
      `<script src="https://boards.greenhouse.io/embed/job_board/js"></script>`,
    ],
    ["a slug with odd characters", `<a href="https://jobs.lever.co/acme%2F..%2Fother">x</a>`],
    ["a Workday URL with no site", `<a href="https://acme.wd5.myworkdayjobs.com/">x</a>`],
    ["a UKG URL with no board", `<a href="https://recruiting2.ultipro.com/ACM1000ACME/">x</a>`],
    ["nothing", `<html><body><h1>Careers</h1></body></html>`],
  ])("ignores %s", (_name, html) => {
    expect(board(html)).toBeNull();
  });
});

describe("resolvePageBoard", () => {
  it("prefers the page's final URL when it redirected onto a board", () => {
    const found = resolvePageBoard(
      "https://jobs.ashbyhq.com/acme",
      `<a href="https://jobs.lever.co/other/1"></a>`,
    );
    expect(found && [found.connector.source, found.boardToken, found.signal]).toEqual([
      "ashby",
      "acme",
      "redirect",
    ]);
  });

  it("checks a redirect target like an embed", () => {
    expect(resolvePageBoard("https://apply.workable.com/j/ABC123", "<p></p>")).toBeNull();
  });

  it("falls back to an embedded board, else null", () => {
    const found = resolvePageBoard(
      "https://acme.com/careers",
      `<a href="https://jobs.lever.co/acme/1"></a>`,
    );
    expect(found && [found.connector.source, found.boardToken, found.signal]).toEqual([
      "lever",
      "acme",
      "embed",
    ]);
    expect(resolvePageBoard("https://acme.com/careers", "<p>No jobs</p>")).toBeNull();
  });
});
