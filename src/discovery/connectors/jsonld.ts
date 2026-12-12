import { toDate } from "@app/domain/dates";
import type { JobPosting } from "@app/domain/types";
import { makePostingId } from "../posting-id";

const SCRIPT_BLOCK = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

type JsonLdNode = Record<string, unknown>;

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function hasType(node: JsonLdNode, type: string): boolean {
  const t = node["@type"];
  return Array.isArray(t) ? t.includes(type) : t === type;
}

/** Resolve a JSON-LD url against the page it was found on, so relative hrefs become absolute. */
function resolveUrl(raw: string | undefined, pageUrl: string): string {
  if (!raw) {
    return pageUrl;
  }
  try {
    return new URL(raw, pageUrl).toString();
  } catch {
    return pageUrl;
  }
}

/** Read schema.org jobLocationType; "TELECOMMUTE" → true; other present value → false; absent → undefined. */
function readJobLocationType(node: JsonLdNode): boolean | undefined {
  const value = asString(node.jobLocationType);
  if (value === undefined) return undefined;
  // Case/whitespace-insensitive: feeds emit "TELECOMMUTE", "Telecommute", " telecommute ", etc.
  return value.trim().toUpperCase() === "TELECOMMUTE";
}

/** Pull the human-readable locality out of schema.org's nested jobLocation shape. */
function readLocation(node: JsonLdNode): string | undefined {
  const location = node.jobLocation;
  const place = Array.isArray(location) ? location[0] : location;
  if (place && typeof place === "object") {
    const address = (place as JsonLdNode).address;
    if (address && typeof address === "object") {
      return asString((address as JsonLdNode).addressLocality);
    }
  }
  return undefined;
}

/**
 * Recursively collect every JobPosting node — whether top-level, in `@graph`, in an
 * `itemListElement`/`mainEntity`, or any other nesting — by descending into every array
 * and object value. A JobPosting's own fields are not traversed further.
 */
function collectJobPostings(value: unknown, out: JsonLdNode[]): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectJobPostings(item, out);
    }
    return;
  }
  if (!value || typeof value !== "object") {
    return;
  }
  const node = value as JsonLdNode;
  if (hasType(node, "JobPosting")) {
    out.push(node);
    return;
  }
  for (const child of Object.values(node)) {
    collectJobPostings(child, out);
  }
}

/** Collect every JobPosting JSON-LD node embedded in a page (shared by the helpers below). */
function jobPostingNodes(html: string): JsonLdNode[] {
  const nodes: JsonLdNode[] = [];
  for (const match of html.matchAll(SCRIPT_BLOCK)) {
    const block = match[1];
    if (!block) {
      continue;
    }
    try {
      collectJobPostings(JSON.parse(block), nodes);
    } catch {
      // A malformed JSON-LD block is skipped, never fatal.
    }
  }
  return nodes;
}

/**
 * Pull just the `description` from the first JobPosting JSON-LD node on a page. Used by connectors
 * (e.g. Breezy) whose JSON list omits the description but whose position pages embed it as JSON-LD,
 * so the description can be read over plain HTTP instead of a full browser render. Returns undefined
 * when no JobPosting / description is present.
 */
export function extractJsonLdDescription(html: string): string | undefined {
  for (const node of jobPostingNodes(html)) {
    const description = asString(node.description)?.trim();
    if (description) {
      return description;
    }
  }
  return undefined;
}

/**
 * Deterministic, network-free core of the browser fallback: find every
 * `schema.org/JobPosting` embedded as JSON-LD in a page and normalize it. A block with
 * malformed JSON, or a posting missing a title, is skipped without throwing.
 */
export function extractJsonLdPostings(
  html: string,
  pageUrl: string,
  company: string,
): JobPosting[] {
  const fetchedAt = new Date();
  const postings: JobPosting[] = [];
  for (const node of jobPostingNodes(html)) {
    const title = asString(node.title);
    if (!title) {
      continue;
    }
    const url = resolveUrl(asString(node.url), pageUrl);
    const remote = readJobLocationType(node);
    const postedAt = toDate(asString(node.datePosted));
    postings.push({
      id: makePostingId({ source: "browser", title, url }),
      company,
      title,
      url,
      source: "browser",
      description: asString(node.description) ?? "",
      location: readLocation(node),
      ...(remote !== undefined ? { remote } : {}),
      ...(postedAt ? { postedAt } : {}),
      fetchedAt,
    });
  }
  return postings;
}

/** What a job page's `JobPosting` says about the job, for connectors that read one job per page. */
export type JobPostingData = {
  title: string;
  description: string;
  /** The hiring organization's name, when given. */
  organization?: string;
  location?: string;
  remote?: boolean;
  postedAt?: Date;
  /** When the posting closes (`validThrough`). */
  validThrough?: Date;
  /** The employer's own id for the job (`identifier.value`, or a plain string). */
  identifier?: string;
};

function readDate(value: unknown): Date | undefined {
  const text = asString(value);
  if (!text) return undefined;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function readName(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (value && typeof value === "object")
    return asString((value as JsonLdNode).name)?.trim() || undefined;
  return undefined;
}

/** A place as display text: "Austin, TX, US" from a PostalAddress, or a plain name. */
function readPlace(place: unknown): string | undefined {
  if (!place || typeof place !== "object") return readName(place);
  const node = place as JsonLdNode;
  const address = node.address;
  if (address && typeof address === "object") {
    const a = address as JsonLdNode;
    const parts = [a.addressLocality, a.addressRegion, readName(a.addressCountry)]
      .map((part) => (typeof part === "string" ? part.trim() : undefined))
      .filter((part): part is string => Boolean(part));
    if (parts.length > 0) return [...new Set(parts)].join(", ");
  }
  return typeof address === "string" ? address.trim() || readName(node) : readName(node);
}

function asList(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** Every place a posting names: its job locations, or for a remote job where applicants may live. */
function readPlaces(node: JsonLdNode, remote: boolean | undefined): string | undefined {
  const places = asList(node.jobLocation).map(readPlace);
  const applicantAreas = asList(node.applicantLocationRequirements).map(readPlace);
  const named = [...places, ...(remote || places.every((p) => !p) ? applicantAreas : [])].filter(
    (place): place is string => Boolean(place),
  );
  if (named.length === 0) return remote ? "Remote" : undefined;
  const joined = [...new Set(named)].join("; ");
  return remote && !/remote/i.test(joined) ? `Remote (${joined})` : joined;
}

function readIdentifier(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number")
    return String(value).trim() || undefined;
  if (value && typeof value === "object") {
    const id = (value as JsonLdNode).value;
    return typeof id === "string" || typeof id === "number"
      ? String(id).trim() || undefined
      : undefined;
  }
  return undefined;
}

/** The first titled `JobPosting` on a job page, mapped; undefined when the page has none. */
export function readJobPostingPage(html: string): JobPostingData | undefined {
  for (const node of jobPostingNodes(html)) {
    const title = asString(node.title)?.trim();
    if (!title) continue;
    const remote = readJobLocationType(node);
    const organization = readName(node.hiringOrganization);
    const location = readPlaces(node, remote);
    const postedAt = readDate(node.datePosted);
    const validThrough = readDate(node.validThrough);
    const identifier = readIdentifier(node.identifier);
    return {
      title,
      description: asString(node.description)?.trim() ?? "",
      ...(organization ? { organization } : {}),
      ...(location ? { location } : {}),
      ...(remote !== undefined ? { remote } : {}),
      ...(postedAt ? { postedAt } : {}),
      ...(validThrough ? { validThrough } : {}),
      ...(identifier ? { identifier } : {}),
    };
  }
  return undefined;
}

/** Whether a page's `JobPosting` says the job has closed (`validThrough` before `now`). */
export function isJobPostingClosed(html: string, now: Date): boolean {
  const validThrough = readJobPostingPage(html)?.validThrough;
  return validThrough !== undefined && validThrough.getTime() < now.getTime();
}
