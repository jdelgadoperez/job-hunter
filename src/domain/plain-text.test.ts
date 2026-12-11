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

  it("strips every element, including unlisted, namespaced and custom ones", () => {
    expect(
      plainText(
        "<p>x <time datetime=1>y</time> <st1:place>Paris</st1:place> <x-foo a=b>z</x-foo></p>",
      ),
    ).toBe("x y Paris z");
  });

  it("drops doctypes, XML declarations and Word's conditional markers", () => {
    expect(
      plainText('<?xml version="1.0"?><!DOCTYPE html><p><![if !supportLists]>- <![endif]>Item</p>'),
    ).toBe("- Item");
  });

  it("ignores line breaks inside comments and doesn't treat </pre> as </p>", () => {
    expect(plainText("<p>A<!-- <br> --> B</p><pre>x</pre>y")).toBe("A B\nxy");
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
    expect(descriptionText("<p>Word<o:p></o:p> export</p>")).toBe("Word export");
  });

  it("keeps plain text, line breaks and a bare < intact", () => {
    expect(descriptionText("Pay < $100k\nTeam of 5 &amp; growing")).toBe(
      "Pay < $100k\nTeam of 5 & growing",
    );
  });

  it("keeps generics and other non-HTML angle brackets", () => {
    expect(descriptionText("Know List<T> and Vec<u8>")).toBe("Know List<T> and Vec<u8>");
    expect(descriptionText("<p>Know List&lt;T&gt; and <b>Rust</b></p>")).toBe(
      "Know List<T> and Rust",
    );
  });

  it("keeps an escaped tag that real HTML mentions as text", () => {
    expect(descriptionText("<p>Use &lt;div&gt; and &amp;lt;</p>")).toBe("Use <div> and &lt;");
  });

  it("keeps code that was escaped twice readable", () => {
    expect(descriptionText("&lt;p&gt;std::vector&amp;lt;int&amp;gt;&lt;/p&gt;")).toBe(
      "std::vector<int>",
    );
  });
});
