import { describe, expect, it } from "vitest";
import { jobDescription } from "./job-description";

const job = { title: "Engineer", location: "Berlin" };

describe("jobDescription", () => {
  it("passes a job's text through as the board sent it", () => {
    expect(jobDescription("<p>Build things</p>", job)).toEqual({
      description: "<p>Build things</p>",
    });
  });

  it.each([undefined, "", "<p>&nbsp;</p>"])("marks a job without text (%j) as unread", (text) => {
    expect(jobDescription(text, job)).toEqual({
      description: "Engineer — Berlin",
      descriptionUnread: true,
    });
    expect(jobDescription(text, { title: "Engineer" }).description).toBe("Engineer");
  });
});
