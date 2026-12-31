import { fieldPack, isPackActive, type PackModes, parsePackModes } from "@app/domain/field-packs";
import type { SettingsReader } from "@app/matching/resolve-settings";
import { FIELD_PACKS_SETTING } from "@app/matching/settings-keys";
import employers from "./data/field-pack-employers.json";
import type { CompanyLead, LeadSource, LeadSourceDeps, LeadSourceResult } from "./types";

const SOURCE = "field-pack-employers";

/** One employer known to hire for a field: a display name and a careers URL on a supported ATS. */
export type PackEmployer = { company: string; careersUrl: string };

/** The bundled list: pack id → employers. Versioned so a contribution is easy to review. */
export type PackEmployerList = { version: number; packs: Record<string, PackEmployer[]> };

export const PACK_EMPLOYERS: PackEmployerList = employers;

function packModes(settings: SettingsReader): PackModes {
  return parsePackModes(settings.getSetting(FIELD_PACKS_SETTING));
}

/**
 * Employers that hire for each field pack (`data/field-pack-employers.json`), as a shared
 * `LeadSource`. The company directory is mostly tech, so a field like veterinary medicine would
 * otherwise get few roles; these lists fill that gap.
 *
 * - `scope: "active"` (local scans, the default): only packs active in the user's config: core
 *   packs unless excluded, opt-in packs (veterinary, nonprofit) only once included.
 * - `scope: "all"` (the hosted scanner): every pack, so the shared feed carries every field and
 *   each user picks roles from it by score (their other roles stay useful outside the pack).
 *
 * Never throws and needs no network itself.
 */
export class FieldPackEmployersSource implements LeadSource {
  readonly name = SOURCE;

  constructor(
    private readonly scope: "active" | "all" = "active",
    private readonly list: PackEmployerList = PACK_EMPLOYERS,
  ) {}

  async fetch(deps: LeadSourceDeps): Promise<LeadSourceResult> {
    const modes = packModes(deps.settings);
    const leads: CompanyLead[] = [];
    for (const [packId, entries] of Object.entries(this.list.packs)) {
      if (this.scope === "active" && !isPackActive(packId, modes)) continue;
      const label = fieldPack(packId).label;
      for (const entry of entries) {
        leads.push({
          company: entry.company,
          careersUrl: entry.careersUrl,
          categories: [label],
          expectsPostings: true,
        });
      }
    }
    return { leads, warnings: [] };
  }
}
