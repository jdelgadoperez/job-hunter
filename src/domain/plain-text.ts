import { decodeNamedCharacterReference } from "decode-named-character-reference";

/**
 * Decode HTML/XML character references: every named entity HTML defines (`&eacute;`, `&mdash;`,
 * `&rsquo;`, …) plus numeric ones. `keep` names decoded characters to leave escaped as written.
 * An unknown name is left as written.
 */
export function decodeEntities(text: string, keep: ReadonlySet<string> = new Set()): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, code: string) => {
    let decoded: string | undefined;
    if (code[0] === "#") {
      const n =
        code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      decoded = Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : undefined;
    } else {
      decoded = decodeNamedCharacterReference(code) || undefined;
    }
    return decoded === undefined || keep.has(decoded) ? whole : decoded;
  });
}

const HTML_TAG = /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?\/?>/i;
const ESCAPED_TAG = /&lt;\/?[a-z][a-z0-9]*(?:\s|&gt;|\/)/i;

/** Collapse runs of spaces (non-breaking ones included) and trim; line breaks are kept. */
function tidySpaces(text: string): string {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** HTML to plain text: block tags become line breaks, other tags are dropped, entities decoded. */
export function plainText(html: string): string {
  return tidySpaces(
    decodeEntities(
      html
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
        .replace(/<\s*(br|\/p|\/div|\/li|\/h\d|\/ul|\/ol|\/tr)\b[^>]*>/gi, "\n")
        .replace(new RegExp(HTML_TAG.source, "gi"), ""),
    ),
  );
}

/**
 * A job description as plain text, whatever form the board sent it in: plain text, HTML, or HTML
 * escaped once (Greenhouse sends `&lt;p&gt;…`). Escaped HTML is unescaped only when the text has
 * no real tags, so a real HTML description that mentions `&lt;div&gt;` keeps it as text. Plain
 * text keeps its line breaks; only entities are decoded. Run it once, on the raw description.
 */
export function descriptionText(raw: string): string {
  const html = !HTML_TAG.test(raw) && ESCAPED_TAG.test(raw) ? decodeEntities(raw) : raw;
  if (HTML_TAG.test(html)) return plainText(html);
  return tidySpaces(decodeEntities(html));
}
