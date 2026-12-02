import { sharedOnly } from "@app/discovery/sources/registry";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import {
  SubmittedCompaniesSource,
  type SubmittedCompanyRow,
  submittedCompaniesQuery,
} from "./submitted-companies-source";

const returning = (rows: SubmittedCompanyRow[]) => async () => rows;

describe("SubmittedCompaniesSource", () => {
  it("emits one lead per active row, trimming the URL and name", async () => {
    const source = new SubmittedCompaniesSource(
      returning([
        { careers_url: " https://boards.greenhouse.io/acme ", name: " Acme " },
        { careers_url: "https://jobs.lever.co/globex", name: "Globex" },
      ]),
    );

    const result = await source.fetch();

    expect(result.leads).toEqual([
      { company: "Acme", careersUrl: "https://boards.greenhouse.io/acme", categories: [] },
      { company: "Globex", careersUrl: "https://jobs.lever.co/globex", categories: [] },
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("falls back to the URL when the name is blank", async () => {
    const source = new SubmittedCompaniesSource(
      returning([{ careers_url: "https://acme.example/careers", name: "  " }]),
    );

    const result = await source.fetch();

    expect(result.leads[0]?.company).toBe("https://acme.example/careers");
  });

  it("skips a non-http(s) URL with a warning instead of crawling it", async () => {
    const source = new SubmittedCompaniesSource(
      returning([
        { careers_url: "javascript:alert(1)", name: "Bad" },
        { careers_url: "not a url", name: "Worse" },
        { careers_url: "https://ok.example/jobs", name: "Ok" },
      ]),
    );

    const result = await source.fetch();

    expect(result.leads.map((lead) => lead.company)).toEqual(["Ok"]);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings.every((warning) => warning.source === "submitted")).toBe(true);
  });

  it("degrades to a warning when the query fails", async () => {
    const source = new SubmittedCompaniesSource(async () => {
      throw new Error('relation "submitted_companies" does not exist');
    });

    const result = await source.fetch();

    expect(result.leads).toEqual([]);
    expect(result.warnings).toEqual([
      {
        source: "submitted",
        message:
          'could not read submitted companies: relation "submitted_companies" does not exist',
      },
    ]);
  });

  it("is a shared (not personal) source, so the worker keeps it", () => {
    const source = new SubmittedCompaniesSource(returning([]));
    expect(sharedOnly([source])).toEqual([source]);
  });
});

describe("submittedCompaniesQuery", () => {
  it("selects only active rows", async () => {
    const seen: string[] = [];
    const rows = [{ careers_url: "https://acme.example/jobs", name: "Acme" }];
    const fakeSql = ((strings: TemplateStringsArray) => {
      seen.push(strings.join("?"));
      return Promise.resolve(rows);
    }) as unknown as Sql;

    await expect(submittedCompaniesQuery(fakeSql)()).resolves.toEqual(rows);
    expect(seen[0]).toMatch(/FROM submitted_companies WHERE status = 'active'/);
  });
});
