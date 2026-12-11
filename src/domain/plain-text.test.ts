import { describe, expect, it } from "vitest";
import { decodeEntities, descriptionText, plainText } from "./plain-text";

describe("decodeEntities", () => {
  it("decodes every named entity HTML defines, plus numeric ones", () => {
    expect(decodeEntities("caf&eacute; &mdash; it&rsquo;s &euro;5 &#169; &#x2122;")).toBe(
      "café — it’s €5 © ™",
    );
  });

  it("leaves unknown names and kept characters as written", () => {
    expect(decodeEntities("&notathing; &lt;b&gt;", new Set(["<"]))).toBe("&notathing; &lt;b>");
  });
});

describe("plainText", () => {
  it("turns block tags into line breaks", () => {
    expect(
      plainText("<h2>About</h2><p>We build&nbsp;things.</p><ul><li>Go</li><li>SQL</li></ul>"),
    ).toBe("About\nWe build things.\nGo\nSQL");
  });

  it("drops scripts, styles and comments", () => {
    expect(plainText("<style>p{}</style><p>Hi<!-- x --></p><script>x()</script>")).toBe("Hi");
  });
});

describe("descriptionText", () => {
  it("unescapes and strips HTML that was escaped once (Greenhouse)", () => {
    expect(
      descriptionText("&lt;p&gt;Build &amp;amp; ship.&lt;/p&gt;&lt;p&gt;Remote&lt;/p&gt;"),
    ).toBe("Build & ship.\nRemote");
  });

  it("strips plain HTML", () => {
    expect(descriptionText("<div><strong>Role</strong>: engineer</div>")).toBe("Role: engineer");
  });

  it("keeps plain text, line breaks and a bare < intact", () => {
    expect(descriptionText("Pay < $100k\nTeam of 5 &amp; growing")).toBe(
      "Pay < $100k\nTeam of 5 & growing",
    );
  });

  it("is stable when run twice", () => {
    const once = descriptionText("&lt;p&gt;A &amp;amp; B&lt;/p&gt;");
    expect(descriptionText(once)).toBe(once);
  });
});
