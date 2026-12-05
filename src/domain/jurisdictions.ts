/**
 * Licensing jurisdictions: US states (plus DC) and Canadian provinces/territories, by code and
 * name, plus the multistate compact pseudo-jurisdiction. Canonical form is the full name
 * ("Florida", "Ontario"), so stored credentials read naturally and compare exactly.
 */

const US: Record<string, string> = {
  AL: "Alabama",
  AK: "Alaska",
  AZ: "Arizona",
  AR: "Arkansas",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DE: "Delaware",
  DC: "District of Columbia",
  FL: "Florida",
  GA: "Georgia",
  HI: "Hawaii",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  IA: "Iowa",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  ME: "Maine",
  MD: "Maryland",
  MA: "Massachusetts",
  MI: "Michigan",
  MN: "Minnesota",
  MS: "Mississippi",
  MO: "Missouri",
  MT: "Montana",
  NE: "Nebraska",
  NV: "Nevada",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NY: "New York",
  NC: "North Carolina",
  ND: "North Dakota",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VT: "Vermont",
  VA: "Virginia",
  WA: "Washington",
  WV: "West Virginia",
  WI: "Wisconsin",
  WY: "Wyoming",
};

const CANADA: Record<string, string> = {
  AB: "Alberta",
  BC: "British Columbia",
  MB: "Manitoba",
  NB: "New Brunswick",
  NL: "Newfoundland and Labrador",
  NS: "Nova Scotia",
  NT: "Northwest Territories",
  NU: "Nunavut",
  ON: "Ontario",
  PE: "Prince Edward Island",
  QC: "Quebec",
  SK: "Saskatchewan",
  YT: "Yukon",
};

/** A license valid across member states of a licensure compact (e.g. a multistate nursing license). */
export const COMPACT_JURISDICTION = "Multistate compact";

/** Every canonical jurisdiction name, US first, then Canada, then the compact. */
export const JURISDICTIONS: readonly string[] = [
  ...Object.values(US),
  ...Object.values(CANADA),
  COMPACT_JURISDICTION,
];

const BY_KEY = new Map<string, string>();
for (const [code, name] of Object.entries(US)) {
  BY_KEY.set(name.toLowerCase(), name);
  BY_KEY.set(`us-${code.toLowerCase()}`, name);
}
for (const [code, name] of Object.entries(CANADA)) {
  BY_KEY.set(name.toLowerCase(), name);
  BY_KEY.set(`ca-${code.toLowerCase()}`, name);
}
BY_KEY.set("québec", "Quebec");
BY_KEY.set("washington dc", "District of Columbia");
BY_KEY.set("washington d.c.", "District of Columbia");
BY_KEY.set(COMPACT_JURISDICTION.toLowerCase(), COMPACT_JURISDICTION);
BY_KEY.set("compact", COMPACT_JURISDICTION);
BY_KEY.set("multistate", COMPACT_JURISDICTION);

/** US state codes; Canadian codes overlap (CA, PE…), so a bare code is read as a US state. */
const US_CODES = new Map(Object.entries(US));

/**
 * The canonical name for user input: a full name ("florida"), an ISO-style code ("US-FL",
 * "CA-ON"), a bare US state code ("FL"), or "compact". Undefined when it isn't a jurisdiction.
 */
export function normalizeJurisdiction(input: string): string | undefined {
  const key = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (!key) return undefined;
  return BY_KEY.get(key) ?? US_CODES.get(key.toUpperCase());
}

/** Full jurisdiction names, longest first (so "West Virginia" wins over "Virginia"). */
export const JURISDICTION_NAMES_LONGEST_FIRST: readonly string[] = [...BY_KEY.keys()]
  .filter((key) => !key.includes("-") && BY_KEY.get(key) !== COMPACT_JURISDICTION)
  .sort((a, b) => b.length - a.length);

/** US state codes, uppercase, for text like "licensed in CA". */
export const US_STATE_CODES: ReadonlySet<string> = new Set(Object.keys(US));
