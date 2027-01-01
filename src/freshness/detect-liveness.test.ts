import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import expiredMarkers from "./data/expired-markers.json";
import { detectLiveness, type LivenessSignal } from "./detect-liveness";

function http(overrides: Partial<Extract<LivenessSignal, { kind: "http" }>>): LivenessSignal {
  return {
    kind: "http",
    statusCode: 200,
    originalUrl: "https://example.com/job/1",
    finalUrl: "https://example.com/job/1",
    bodyText: "Apply now for this great role.",
    ...overrides,
  };
}

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)), "utf8");
}

describe("detectLiveness", () => {
  it("treats an ATS feed containing the posting as live", () => {
    expect(detectLiveness({ kind: "ats-feed", feedAvailable: true, postingPresent: true })).toBe(
      "live",
    );
  });

  it("treats an ATS feed missing the posting as expired", () => {
    expect(detectLiveness({ kind: "ats-feed", feedAvailable: true, postingPresent: false })).toBe(
      "expired",
    );
  });

  it("treats an unavailable ATS feed as unknown, not expired", () => {
    expect(detectLiveness({ kind: "ats-feed", feedAvailable: false, postingPresent: false })).toBe(
      "unknown",
    );
  });

  it("treats 404/410 as expired", () => {
    expect(detectLiveness(http({ statusCode: 404 }))).toBe("expired");
    expect(detectLiveness(http({ statusCode: 410 }))).toBe("expired");
  });

  it("treats a job page whose JobPosting closed (validThrough passed) as expired", () => {
    const page = (validThrough: string) =>
      `<script type="application/ld+json">${JSON.stringify({
        "@type": "JobPosting",
        title: "Engineer",
        validThrough,
      })}</script>`;
    const now = new Date("2026-12-10T00:00:00Z");
    expect(detectLiveness(http({ bodyText: page("2026-11-30") }), now)).toBe("expired");
    expect(detectLiveness(http({ bodyText: page("2027-01-31") }), now)).toBe("live");
  });

  it("reads a Workday page's own flag for whether the job is still posted", () => {
    const page = (available: string) =>
      `<script>window.workday = window.workday || { appName: "cxs", postingAvailable: ${available}, };</script>`;
    expect(detectLiveness(http({ bodyText: page("false") }))).toBe("expired");
    expect(detectLiveness(http({ bodyText: page("true") }))).toBe("live");
    // The flag outranks text that only looks like a closing notice.
    const notice = "<p>Apply again even if this position has been filled before.</p>";
    expect(detectLiveness(http({ bodyText: page("true") + notice }))).toBe("live");
    // What a page that isn't about one job says (a careers site's front page): not proof of closing.
    expect(detectLiveness(http({ bodyText: page("null") }))).toBe("live");
  });

  it("doesn't take the Workday flag from a refused or throttled request, or another site", () => {
    const flag = "postingAvailable: false";
    for (const statusCode of [403, 429, 503]) {
      const bodyText = `<script>window.workday = { ${flag} };</script>`;
      expect(detectLiveness(http({ statusCode, bodyText }))).toBe("unknown");
    }
    expect(detectLiveness(http({ bodyText: `<script>app = { ${flag} };</script>` }))).toBe("live");
  });

  it("treats expired-marker copy as expired", () => {
    expect(detectLiveness(http({ bodyText: "This position has been filled. Thank you." }))).toBe(
      "expired",
    );
  });

  it("treats a healthy 2xx page as live", () => {
    expect(detectLiveness(http({ statusCode: 200 }))).toBe("live");
  });

  it("treats other status codes as unknown", () => {
    expect(detectLiveness(http({ statusCode: 503 }))).toBe("unknown");
  });
});

describe("Workday page shell", () => {
  it("classifies expired-workday.html as expired on a 200 response", () => {
    expect(detectLiveness(http({ bodyText: fixture("expired-workday.html") }))).toBe("expired");
  });
});

describe("expired-marker validation against captured fixtures", () => {
  const fixtures = [
    "expired-greenhouse.html",
    "expired-lever.html",
    "expired-ashby.html",
    "expired-generic.html",
  ];

  for (const name of fixtures) {
    it(`classifies ${name} as expired on a 200 response`, () => {
      expect(detectLiveness(http({ statusCode: 200, bodyText: fixture(name) }))).toBe("expired");
    });
  }

  it("classifies a captured live page as live", () => {
    expect(
      detectLiveness(http({ statusCode: 200, bodyText: fixture("live-greenhouse.html") })),
    ).toBe("live");
  });

  it("every retained marker matches at least one captured fixture", () => {
    const corpus = fixtures.map((name) => fixture(name).toLowerCase());
    for (const entry of expiredMarkers.markers) {
      const matched = corpus.some((html) => html.includes(entry.marker));
      // A marker with no real-page evidence must be explicitly flagged unverified.
      expect(matched || "unverified" in entry).toBe(true);
    }
  });
});
