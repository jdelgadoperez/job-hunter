import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { makePostingId } from "../posting-id";
import {
  extractJsonLdDescription,
  extractJsonLdPostings,
  isJobPostingClosed,
  readJobPostingPage,
} from "./jsonld";

async function fixtureHtml(): Promise<string> {
  const path = fileURLToPath(new URL("./__fixtures__/jobposting.html", import.meta.url));
  return readFile(path, "utf8");
}

const PAGE_URL = "https://acme.com/careers";

describe("extractJsonLdPostings", () => {
  it("extracts a JobPosting nested in @graph, skipping malformed blocks", async () => {
    const postings = extractJsonLdPostings(await fixtureHtml(), PAGE_URL, "Acme");

    expect(postings).toHaveLength(1);
    const [posting] = postings;
    expect(posting?.title).toBe("Machine Learning Engineer");
    expect(posting?.description).toContain("Python");
    expect(posting?.url).toBe("https://acme.com/careers/ml-engineer");
    expect(posting?.location).toBe("Remote");
    expect(posting?.source).toBe("browser");
    expect(posting?.id).toBe(
      makePostingId({ source: "browser", title: posting?.title ?? "", url: posting?.url ?? "" }),
    );
  });

  it("returns [] for a page with no JSON-LD", () => {
    expect(extractJsonLdPostings("<html><body>no data</body></html>", PAGE_URL, "Acme")).toEqual(
      [],
    );
  });

  it("falls back to the page url when the posting omits its own url", () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Designer",
    })}</script>`;
    const [posting] = extractJsonLdPostings(html, PAGE_URL, "Acme");
    expect(posting?.url).toBe(PAGE_URL);
  });

  it("resolves a relative posting url against the page url", () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Designer",
      url: "/careers/designer",
    })}</script>`;
    const [posting] = extractJsonLdPostings(html, "https://acme.com/jobs", "Acme");
    expect(posting?.url).toBe("https://acme.com/careers/designer");
  });

  it("finds a JobPosting nested outside @graph (e.g. itemListElement)", () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "ItemList",
      itemListElement: [{ "@type": "ListItem", item: { "@type": "JobPosting", title: "Analyst" } }],
    })}</script>`;
    const postings = extractJsonLdPostings(html, PAGE_URL, "Acme");
    expect(postings.map((p) => p.title)).toEqual(["Analyst"]);
  });
});

describe("extractJsonLdPostings — remote field", () => {
  it('sets remote=true when jobLocationType is "TELECOMMUTE"', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Remote Engineer",
      jobLocationType: "TELECOMMUTE",
    })}</script>`;
    const [posting] = extractJsonLdPostings(html, PAGE_URL, "Acme");
    expect(posting?.remote).toBe(true);
  });

  it("matches jobLocationType case- and whitespace-insensitively", () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Remote Engineer",
      jobLocationType: " Telecommute ",
    })}</script>`;
    const [posting] = extractJsonLdPostings(html, PAGE_URL, "Acme");
    expect(posting?.remote).toBe(true);
  });

  it("sets remote=false when jobLocationType is present but not TELECOMMUTE", () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Office Engineer",
      jobLocationType: "TELECOMMUTE_HYBRID",
    })}</script>`;
    const [posting] = extractJsonLdPostings(html, PAGE_URL, "Acme");
    expect(posting?.remote).toBe(false);
  });

  it("leaves remote undefined when jobLocationType is absent", () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Unknown Location",
    })}</script>`;
    const [posting] = extractJsonLdPostings(html, PAGE_URL, "Acme");
    expect(posting?.remote).toBeUndefined();
  });
});

describe("extractJsonLdDescription", () => {
  it("returns the description of the first JobPosting on the page", () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Engineer",
      description: "  We need TypeScript skills.  ",
    })}</script>`;
    expect(extractJsonLdDescription(html)).toBe("We need TypeScript skills.");
  });

  it("returns undefined when no JobPosting (or no description) is present", () => {
    expect(extractJsonLdDescription("<html><body>nothing</body></html>")).toBeUndefined();
    const noDesc = `<script type="application/ld+json">${JSON.stringify({
      "@type": "JobPosting",
      title: "Engineer",
    })}</script>`;
    expect(extractJsonLdDescription(noDesc)).toBeUndefined();
  });
});

describe("extractJsonLdPostings — posted date", () => {
  it("reads datePosted as postedAt, and ignores an unparseable one", () => {
    const html = `<script type="application/ld+json">${JSON.stringify([
      { "@type": "JobPosting", title: "Dated", datePosted: "2026-11-04" },
      { "@type": "JobPosting", title: "Undated", datePosted: "sometime" },
    ])}</script>`;
    const [dated, undated] = extractJsonLdPostings(html, PAGE_URL, "Acme");
    expect(dated?.postedAt?.toISOString()).toBe("2026-11-04T00:00:00.000Z");
    expect(undated?.postedAt).toBeUndefined();
  });
});

describe("readJobPostingPage", () => {
  const page = (node: Record<string, unknown>) =>
    `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", ...node })}</script>`;

  it("maps the fields a job page carries", () => {
    const data = readJobPostingPage(
      page({
        title: " Staff Engineer ",
        description: " <p>Build things</p> ",
        hiringOrganization: { "@type": "Organization", name: "Acme" },
        jobLocation: [
          { address: { addressLocality: "Austin", addressRegion: "TX", addressCountry: "US" } },
          { address: { addressLocality: "Denver", addressCountry: { name: "US" } } },
        ],
        datePosted: "2026-12-01T00:00:00Z",
        validThrough: "2027-01-01",
        identifier: { "@type": "PropertyValue", value: 1234 },
      }),
    );
    expect(data).toEqual({
      title: "Staff Engineer",
      description: "<p>Build things</p>",
      organization: "Acme",
      location: "Austin, TX, US; Denver, US",
      postedAt: new Date("2026-12-01T00:00:00Z"),
      validThrough: new Date("2027-01-01"),
      identifier: "1234",
    });
  });

  it("reads remote jobs and where their applicants may live", () => {
    expect(
      readJobPostingPage(
        page({
          title: "Engineer",
          jobLocationType: "TELECOMMUTE",
          applicantLocationRequirements: [{ "@type": "Country", name: "Canada" }, "US"],
          identifier: "R-9",
          datePosted: "not a date",
        }),
      ),
    ).toEqual({
      title: "Engineer",
      description: "",
      location: "Remote (Canada; US)",
      remote: true,
      identifier: "R-9",
    });
    expect(readJobPostingPage(page({ title: "Anywhere", jobLocationType: "TELECOMMUTE" }))).toEqual(
      { title: "Anywhere", description: "", location: "Remote", remote: true },
    );
  });

  it("is undefined without a titled JobPosting", () => {
    expect(readJobPostingPage("<html></html>")).toBeUndefined();
    expect(readJobPostingPage(page({ description: "no title" }))).toBeUndefined();
  });

  it("knows when a posting has closed", () => {
    const now = new Date("2026-12-10T00:00:00Z");
    expect(isJobPostingClosed(page({ title: "a", validThrough: "2026-12-09" }), now)).toBe(true);
    expect(isJobPostingClosed(page({ title: "a", validThrough: "2026-12-11" }), now)).toBe(false);
    expect(isJobPostingClosed(page({ title: "a" }), now)).toBe(false);
  });
});
