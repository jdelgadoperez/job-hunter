/**
 * robots.txt (RFC 9309): the rules a site sets for automated readers. job-hunter reads it before any
 * other request to a host it crawls page by page (the sitemap + JobPosting connector) and honors its
 * `Disallow`/`Allow` rules, `Crawl-delay`, and `Sitemap` lines.
 */

/** The product token job-hunter identifies as, in robots.txt groups and its User-Agent. */
export const ROBOTS_AGENT = "job-hunter";

/** An identifying User-Agent for crawls that honor robots.txt, so a site can tell who's reading. */
export const IDENTIFYING_USER_AGENT = `${ROBOTS_AGENT}/1 (+https://github.com/jdelgadoperez/job-hunter)`;

export type RobotsRules = {
  /** Whether `path` (pathname plus query) may be fetched. */
  isAllowed(path: string): boolean;
  /** The group's `Crawl-delay`, in seconds, when set. */
  crawlDelaySec?: number;
  /** `Sitemap:` URLs, which apply to the whole file regardless of group. */
  sitemaps: string[];
};

type Rule = { allow: boolean; pattern: string };
type Group = { agents: string[]; rules: Rule[]; crawlDelaySec?: number };

/** Everything allowed: no robots.txt (a 404 or 410), or one with no group for us. */
export const ALLOW_ALL: RobotsRules = { isAllowed: () => true, sitemaps: [] };

/** Parse a robots.txt for `agent`: its own group if one names it, else the `*` group. */
export function parseRobots(text: string, agent = ROBOTS_AGENT): RobotsRules {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | undefined;
  // Consecutive user-agent lines share one group; a rule line ends the agent list.
  let collectingAgents = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "sitemap") {
      if (value) sitemaps.push(value);
    } else if (key === "user-agent") {
      if (!collectingAgents || !current) {
        current = { agents: [], rules: [] };
        groups.push(current);
        collectingAgents = true;
      }
      current.agents.push(value.toLowerCase());
    } else if (current) {
      collectingAgents = false;
      if (key === "allow" || key === "disallow") {
        // An empty Disallow allows everything; it adds no rule.
        if (value) current.rules.push({ allow: key === "allow", pattern: value });
      } else if (key === "crawl-delay") {
        const seconds = Number(value);
        if (Number.isFinite(seconds) && seconds >= 0) current.crawlDelaySec = seconds;
      }
    }
  }

  // RFC 9309: the product token matches case-insensitively and whole, not as a prefix (a
  // `User-agent: job` group isn't ours); a version suffix such as `job-hunter/1` still matches.
  const token = agent.toLowerCase();
  const own = groups.filter((group) =>
    group.agents.some((name) => name !== "*" && name.split("/")[0] === token),
  );
  const chosen = own.length > 0 ? own : groups.filter((group) => group.agents.includes("*"));
  const rules = chosen.flatMap((group) => group.rules);
  const delays = chosen.flatMap((group) =>
    group.crawlDelaySec === undefined ? [] : [group.crawlDelaySec],
  );
  return {
    isAllowed: (path) => isAllowed(rules, path),
    ...(delays.length > 0 ? { crawlDelaySec: Math.max(...delays) } : {}),
    sitemaps,
  };
}

/** The most specific (longest) matching rule wins; on a tie, Allow wins. No match allows. */
function isAllowed(rules: readonly Rule[], path: string): boolean {
  let best: Rule | undefined;
  for (const rule of rules) {
    if (!matches(rule.pattern, path)) continue;
    if (
      !best ||
      rule.pattern.length > best.pattern.length ||
      (rule.pattern.length === best.pattern.length && rule.allow)
    ) {
      best = rule;
    }
  }
  return best ? best.allow : true;
}

/** A robots path pattern: a prefix match where `*` matches any run and a trailing `$` anchors. */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = safeDecodePath(anchored ? pattern.slice(0, -1) : pattern);
  const source = body
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}${anchored ? "$" : ""}`).test(safeDecodePath(path));
}

/** Compare decoded paths, so `%7E` and `~` match the same rule. */
function safeDecodePath(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}
