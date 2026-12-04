/**
 * Pull the items out of a resume's skills lists ("Skills: NestJS, Redux, Sequelize"). Those lines
 * are comma-separated lists, so splitting them is reliable, and it finds tools the skill
 * dictionary doesn't know yet. Two shapes are read:
 * - any "Label: a, b, c" line whose label names a skills list (Skills, Languages, Frameworks, …);
 * - every list line under a Skills-style heading, until the next heading.
 */

const LIST_LABELS =
  /^(?:technical skills|skills|tech(?:nical)? stack|technologies|tools|tooling|languages|frameworks|libraries|databases|data stores|cloud|cloud & devops|devops|infrastructure|platforms|testing|frontend|front-end|backend|back-end|practices|core competencies)$/;
const MAX_ITEM_WORDS = 4;
const MAX_ITEM_CHARS = 40;
/** Cap the harvest so a pasted wall of text can't flood the suggestions. */
export const MAX_SKILL_LIST_ITEMS = 80;

function clean(line: string): string {
  return line
    .replace(/[*_`#>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A heading: a markdown heading, or a short non-bullet line with no list punctuation. */
function isHeading(raw: string, line: string): boolean {
  if (/^\s*#{1,6}\s/.test(raw)) return true;
  if (/^\s*[-*+•]\s/.test(raw)) return false;
  return line.length > 0 && line.split(" ").length <= 4 && !/[,;:|•·]/.test(line);
}

function splitItems(list: string): string[] {
  return list
    .replace(/[()[\]]/g, ",")
    .split(/[,;|•·]|\s\/\s|\s+and\s+/i)
    .map((item) =>
      item
        .trim()
        .replace(/^[-–]\s*/, "")
        .replace(/[.:]+$/, "")
        .trim(),
    )
    .filter(
      (item) =>
        item.length >= 2 &&
        item.length <= MAX_ITEM_CHARS &&
        /[a-z]/i.test(item) &&
        item.split(/\s+/).length <= MAX_ITEM_WORDS,
    );
}

/** Items from the resume's skills lists, in order, de-duplicated (case-insensitive). */
export function harvestSkillListItems(resumeText: string): string[] {
  const items: string[] = [];
  let inSection = false;
  for (const raw of resumeText.split(/\r?\n/)) {
    const line = clean(raw);
    if (!line) continue;
    const label = line.match(/^([^:]{2,30}):\s*(.+)$/);
    const labelName = label?.[1]?.trim().toLowerCase();
    if (label && labelName && LIST_LABELS.test(labelName)) {
      items.push(...splitItems(label[2] ?? ""));
      continue;
    }
    if (isHeading(raw, line)) {
      inSection = LIST_LABELS.test(line.toLowerCase());
      continue;
    }
    // Under a Skills heading, read list-like lines: any with list punctuation, and bullets (which
    // may hold a single item or use " / " and "and"). Long prose items are dropped by splitItems.
    if (inSection && (/[,;|•·]/.test(line) || /^\s*[-*+•]\s/.test(raw))) {
      // "Languages — TypeScript, Python" style lines: drop a leading label before the list.
      items.push(...splitItems(line.replace(/^[^,;|•·]{2,30}\s[—–-]\s/, "")));
    }
  }
  const seen = new Set<string>();
  return items
    .filter((item) => {
      const key = item.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_SKILL_LIST_ITEMS);
}
