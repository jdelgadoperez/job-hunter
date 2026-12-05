import { X } from "lucide-react";
import { type FormEvent, useState } from "react";
import type { Credential, FieldPack, PackMode } from "../api";
import {
  Button,
  Card,
  CardHeader,
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  Pill,
} from "../components/ui";
import { formatCount } from "../format";
import {
  useAddSkill,
  useAddSkillAlias,
  useFieldPacks,
  useProfile,
  useRemoveSkill,
  useRemoveSkillAlias,
  useSetFieldPackMode,
  useSkillAliases,
  useSkills,
  useUpdateCredentials,
  useUpdateProfileSkills,
  useUpdateRoleKeywords,
} from "../hooks";

function Chip({
  label,
  onRemove,
  disabled = false,
}: {
  label: string;
  onRemove: () => void;
  disabled?: boolean;
}) {
  return (
    <span className="inline-flex h-7 items-center gap-1 rounded-md bg-subtle pr-1 pl-2.5 text-sm text-fg">
      {label}
      <button
        type="button"
        onClick={onRemove}
        disabled={disabled}
        aria-label={`Remove ${label}`}
        className="flex h-5 w-5 items-center justify-center rounded text-faint transition-colors hover:bg-active hover:text-danger focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50"
      >
        <X size={13} aria-hidden="true" />
      </button>
    </span>
  );
}

const PARSER_LABELS = {
  keywords: "Parsed with keywords.",
  ai: "Parsed with keywords + Claude.",
  "ai-fallback":
    "Parsed with keywords (the Claude pass failed, so only keyword results are shown).",
} as const;

/** A dashed "+ label" button for a one-click suggestion. */
function SuggestionChip({
  label,
  ariaLabel,
  onClick,
  disabled,
}: {
  label: string;
  ariaLabel: string;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2.5 text-sm text-fg transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50"
    >
      + {label}
    </button>
  );
}

function ProfileSkills() {
  const profile = useProfile();
  const dict = useSkills();
  const packs = useFieldPacks();
  const update = useUpdateProfileSkills();
  const addSkill = useAddSkill();
  const [draft, setDraft] = useState("");

  const skills = profile.data?.skills ?? [];

  // Dictionary terms not already on the profile, offered as type-ahead suggestions. Terms in a
  // field that's off are left out: they wouldn't match any posting.
  const onProfile = new Set(skills);
  const known = new Set((dict.data ?? []).map((s) => s.name));
  const inactive = new Set((packs.data ?? []).filter((p) => !p.active).map((p) => p.id));
  const suggestions = (dict.data ?? [])
    .filter((s) => !onProfile.has(s.name) && !inactive.has(s.category))
    .map((s) => s.name);
  // Skills-section items the dictionary didn't know at upload time and still doesn't.
  const unknown = (profile.data?.unknownSkills ?? []).filter(
    (u) => !known.has(u.name) && !onProfile.has(u.name),
  );
  const busy = update.isPending || addSkill.isPending;

  // Teach the dictionary the term (so future uploads detect it) and put it on the profile.
  function adopt(name: string, category?: string) {
    addSkill.mutate(
      { name, category: category ?? "other" },
      { onSuccess: () => update.mutate([...skills, name]) },
    );
  }

  function add(e: FormEvent) {
    e.preventDefault();
    const value = draft.trim();
    if (!value) return;
    update.mutate([...skills, value]);
    setDraft("");
  }

  return (
    <Card>
      <CardHeader
        title="Your skills"
        meta={skills.length > 0 ? formatCount(skills.length) : undefined}
      />
      <p className="mt-1 text-sm text-muted">
        These are matched against every posting. Search the dictionary or type a brand-new skill —
        changes apply on the next scan. Postings Claude already scored keep their scores until you
        re-score.
      </p>
      {profile.data?.parsedWith ? (
        <p className="mt-1 text-xs text-faint">{PARSER_LABELS[profile.data.parsedWith]}</p>
      ) : null}

      {profile.isPending ? (
        <Loading />
      ) : profile.isError ? (
        <ErrorNote error={profile.error} />
      ) : (
        <>
          <div className="mt-4 flex flex-wrap gap-1.5">
            {skills.length === 0 ? (
              <span className="text-sm text-faint">No skills yet.</span>
            ) : (
              skills.map((s) => (
                <Chip
                  key={s}
                  label={s}
                  onRemove={() => update.mutate(skills.filter((x) => x !== s))}
                  // Each save sends the whole list, so a second click mid-save would undo the first.
                  disabled={busy}
                />
              ))
            )}
          </div>
          {unknown.length > 0 ? (
            <div className="mt-4">
              <p className="text-sm text-muted">
                Listed on your resume but not in the skill dictionary. Add one to match on it:
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {unknown.map((u) => (
                  <SuggestionChip
                    key={u.name}
                    label={u.name}
                    ariaLabel={`Add ${u.name} to the dictionary and your skills`}
                    onClick={() => adopt(u.name, u.category)}
                    disabled={busy}
                  />
                ))}
              </div>
            </div>
          ) : null}
          <form onSubmit={add} className="mt-4 flex gap-2">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              list="profile-skill-options"
              placeholder="Search the dictionary or add a new skill…"
              className="input mt-0 flex-1"
            />
            <datalist id="profile-skill-options">
              {suggestions.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <Button type="submit" disabled={busy || !draft.trim()}>
              Add
            </Button>
          </form>
          {update.isError ? <ErrorNote error={update.error} /> : null}
          {addSkill.isError ? <ErrorNote error={addSkill.error} /> : null}
        </>
      )}
    </Card>
  );
}

function RoleKeywords() {
  const profile = useProfile();
  const update = useUpdateRoleKeywords();
  const [draft, setDraft] = useState("");

  const keywords = profile.data?.roleKeywords ?? [];
  const current = new Set(keywords);
  const suggestions = (profile.data?.suggestedRoleKeywords ?? []).filter((k) => !current.has(k));

  function add(e: FormEvent) {
    e.preventDefault();
    const value = draft.trim();
    if (!value) return;
    update.mutate([...keywords, value]);
    setDraft("");
  }

  return (
    <Card>
      <CardHeader
        title="Role keywords"
        meta={keywords.length > 0 ? formatCount(keywords.length) : undefined}
      />
      <p className="mt-1 text-sm text-muted">
        Words to look for in job titles, like "platform", "backend" or "staff". A title with two or
        more of them gets full title credit (40% of the match score). Changes apply on the next
        scan. Postings Claude already scored keep their scores until you re-score.
      </p>

      {profile.isPending ? (
        <Loading />
      ) : profile.isError ? (
        <ErrorNote error={profile.error} />
      ) : !profile.data ? (
        <p className="mt-4 text-sm text-faint">Upload a resume first.</p>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap gap-1.5">
            {keywords.length === 0 ? (
              <span className="text-sm text-faint">
                No role keywords yet, so titles don't count toward the score.
              </span>
            ) : (
              keywords.map((k) => (
                <Chip
                  key={k}
                  label={k}
                  onRemove={() => update.mutate(keywords.filter((x) => x !== k))}
                  disabled={update.isPending}
                />
              ))
            )}
          </div>
          {suggestions.length > 0 ? (
            <div className="mt-4">
              <p className="text-sm text-muted">Suggested from your resume's job titles:</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {suggestions.map((k) => (
                  <SuggestionChip
                    key={k}
                    label={k}
                    ariaLabel={`Add suggested keyword ${k}`}
                    onClick={() => update.mutate([...keywords, k])}
                    disabled={update.isPending}
                  />
                ))}
                {suggestions.length > 1 ? (
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-7 px-2.5"
                    onClick={() => update.mutate([...keywords, ...suggestions])}
                    disabled={update.isPending}
                  >
                    Add all
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          <form onSubmit={add} className="mt-4 flex gap-2">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Add a title keyword…"
              aria-label="Role keyword"
              className="input mt-0 flex-1"
            />
            <Button type="submit" disabled={update.isPending || !draft.trim()}>
              Add
            </Button>
          </form>
          {update.isError ? <ErrorNote error={update.error} /> : null}
        </>
      )}
    </Card>
  );
}

const credentialLabel = (c: Credential) =>
  c.jurisdictions.length > 0 ? `${c.name} (${c.jurisdictions.join(", ")})` : c.name;

function Licenses() {
  const profile = useProfile();
  const update = useUpdateCredentials();
  const [name, setName] = useState("");
  const [where, setWhere] = useState("");

  const credentials = profile.data?.credentials ?? [];
  const suggestions = profile.data?.suggestedCredentials ?? [];

  function add(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    const jurisdictions = where
      .split(",")
      .map((j) => j.trim())
      .filter(Boolean);
    update.mutate([...credentials, { name: trimmed, jurisdictions }], {
      onSuccess: () => {
        setName("");
        setWhere("");
      },
    });
  }

  return (
    <Card>
      <CardHeader
        title="Licenses"
        meta={credentials.length > 0 ? formatCount(credentials.length) : undefined}
      />
      <p className="mt-1 text-sm text-muted">
        Professional licenses you hold and where they're valid. Matches that ask for a license in a
        state or province you haven't listed get a "Needs a license" tag, and you can hide them.
        Leave this empty if your field doesn't need one.
      </p>

      {profile.isPending ? (
        <Loading />
      ) : profile.isError ? (
        <ErrorNote error={profile.error} />
      ) : !profile.data ? (
        <p className="mt-4 text-sm text-faint">Upload a resume first.</p>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap gap-1.5">
            {credentials.length === 0 ? (
              <span className="text-sm text-faint">No licenses listed.</span>
            ) : (
              credentials.map((c) => (
                <Chip
                  key={c.name}
                  label={credentialLabel(c)}
                  onRemove={() => update.mutate(credentials.filter((x) => x.name !== c.name))}
                  disabled={update.isPending}
                />
              ))
            )}
          </div>
          {suggestions.length > 0 ? (
            <div className="mt-4">
              <p className="text-sm text-muted">Found on your resume:</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {suggestions.map((s) => (
                  <SuggestionChip
                    key={s.name}
                    label={credentialLabel(s)}
                    ariaLabel={`Add license ${credentialLabel(s)}`}
                    onClick={() => update.mutate([...credentials, s])}
                    disabled={update.isPending}
                  />
                ))}
              </div>
            </div>
          ) : null}
          <form onSubmit={add} className="mt-4 flex flex-wrap gap-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="License, e.g. RN"
              aria-label="License name"
              className="input mt-0 w-32"
            />
            <input
              value={where}
              onChange={(e) => setWhere(e.target.value)}
              placeholder="Where, e.g. Texas, FL, compact"
              aria-label="Where the license is valid"
              className="input mt-0 min-w-40 flex-1"
            />
            <Button type="submit" disabled={update.isPending || !name.trim()}>
              Add
            </Button>
          </form>
          {update.isError ? <ErrorNote error={update.error} /> : null}
        </>
      )}
    </Card>
  );
}

/** Why a pack does or doesn't count, in a few words. */
function packStatusText(pack: FieldPack): string {
  switch (pack.reason) {
    case "inferred":
      return `One of your areas (${formatCount(pack.profileSkillCount)} of your skills)`;
    case "available":
      return "Not one of your areas yet";
    case "off":
      return "Off until you include it";
    case "included":
      return "Always one of your areas";
    case "excluded":
      return "Ignored when parsing and scoring";
  }
}

const PACK_TONES = {
  inferred: "positive",
  included: "accent",
  excluded: "negative",
  available: "neutral",
  off: "neutral",
} as const;

function FieldPacks() {
  const packs = useFieldPacks();
  const profile = useProfile();
  const setMode = useSetFieldPackMode();

  // Packs worth listing: ones with skills, plus any the user set (an empty pack they included).
  const shown = (packs.data ?? []).filter((p) => p.skillCount > 0 || p.mode !== "auto");
  const labels = new Map((packs.data ?? []).map((p) => [p.id, p.label]));
  const suggestions = (profile.data?.fieldPackSuggestions ?? []).filter(
    (s) => packs.data?.find((p) => p.id === s.pack)?.mode === "auto",
  );

  return (
    <Card>
      <CardHeader title="Fields" />
      <p className="mt-1 text-sm text-muted">
        The dictionary is grouped by field. On Auto, a field counts once your skills include two of
        its terms. Include a field to always count it, or exclude one so its terms never match your
        resume or a posting. Specialist fields stay off until you include them. Changes apply on the
        next scan.
      </p>

      {packs.isPending ? (
        <Loading />
      ) : packs.isError ? (
        <ErrorNote error={packs.error} />
      ) : (
        <>
          {suggestions.map((s) => (
            <div
              key={s.pack}
              className="mt-4 flex flex-wrap items-center gap-2 rounded-md bg-subtle p-3 text-sm"
            >
              <span className="flex-1 text-fg">
                Your resume mentions {s.skills.length} {labels.get(s.pack) ?? s.pack} skills (
                {s.skills.join(", ")}).
              </span>
              <Button
                type="button"
                className="h-7 px-2.5"
                onClick={() => setMode.mutate({ id: s.pack, mode: "include" })}
                disabled={setMode.isPending}
              >
                Include {labels.get(s.pack) ?? s.pack}
              </Button>
            </div>
          ))}
          {shown.length === 0 ? (
            <Empty>The skill dictionary is empty.</Empty>
          ) : (
            <ul className="mt-4 divide-y divide-border">
              {shown.map((pack) => (
                <li key={pack.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-fg">{pack.label}</p>
                    <p className="text-xs text-faint">
                      {formatCount(pack.skillCount)} skills · {packStatusText(pack)}
                    </p>
                  </div>
                  {pack.area ? <Pill tone={PACK_TONES[pack.reason]}>counts</Pill> : null}
                  <select
                    value={pack.mode}
                    aria-label={`${pack.label} field`}
                    onChange={(e) =>
                      setMode.mutate({ id: pack.id, mode: e.target.value as PackMode })
                    }
                    disabled={setMode.isPending}
                    className="select mt-0 w-28"
                  >
                    <option value="auto">Auto</option>
                    <option value="include">Include</option>
                    <option value="exclude">Exclude</option>
                  </select>
                </li>
              ))}
            </ul>
          )}
          {setMode.isError ? <ErrorNote error={setMode.error} /> : null}
        </>
      )}
    </Card>
  );
}

function Dictionary() {
  const dict = useSkills();
  const addSkill = useAddSkill();
  const removeSkill = useRemoveSkill();
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [filter, setFilter] = useState("");

  function add(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    addSkill.mutate({ name: trimmed, category: category.trim() || undefined });
    setName("");
    setCategory("");
  }

  const all = dict.data ?? [];
  const needle = filter.trim().toLowerCase();
  const shown = needle ? all.filter((s) => s.name.includes(needle)) : all;

  return (
    <Card>
      <CardHeader title="Skill dictionary" meta={dict.data ? formatCount(all.length) : undefined} />
      <p className="mt-1 text-sm text-muted">
        The vocabulary the resume parser recognizes. Adding a term here lets future resume uploads
        detect it.
      </p>

      <form onSubmit={add} className="mt-4 flex flex-wrap gap-2">
        <input
          aria-label="Skill name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Skill name"
          className="input mt-0 min-w-40 flex-1"
        />
        <input
          aria-label="Skill category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          placeholder="Category (optional)"
          className="input mt-0 w-40"
        />
        <Button type="submit" disabled={addSkill.isPending || !name.trim()}>
          Add
        </Button>
      </form>

      {dict.isPending ? (
        <Loading label="Loading dictionary…" />
      ) : dict.isError ? (
        <ErrorNote error={dict.error} />
      ) : all.length === 0 ? (
        <div className="mt-4">
          <Empty>The dictionary is empty.</Empty>
        </div>
      ) : (
        <>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Filter the dictionary"
            placeholder="Filter…"
            className="input mt-4"
          />
          <ul className="mt-3 max-h-96 divide-y divide-rule overflow-auto rounded-md border border-border">
            {shown.map((s) => {
              const removing = removeSkill.isPending && removeSkill.variables === s.name;
              return (
                <li
                  key={s.name}
                  className="flex h-9 items-center justify-between px-3 text-sm hover:bg-raised"
                >
                  <span className="min-w-0 truncate">
                    {s.name} <span className="text-xs text-faint">· {s.category}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => removeSkill.mutate(s.name)}
                    disabled={removing}
                    aria-label={`Remove ${s.name}`}
                    className="flex h-6 w-6 items-center justify-center rounded text-faint transition-colors hover:bg-subtle hover:text-danger focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
            {shown.length === 0 ? (
              <li className="px-3 py-2 text-sm text-faint">No matches.</li>
            ) : null}
          </ul>
        </>
      )}
    </Card>
  );
}

function Aliases() {
  const aliases = useSkillAliases();
  const dict = useSkills();
  const addAlias = useAddSkillAlias();
  const removeAlias = useRemoveSkillAlias();
  const [alias, setAlias] = useState("");
  const [skill, setSkill] = useState("");

  function add(e: FormEvent) {
    e.preventDefault();
    if (!alias.trim() || !skill.trim()) return;
    addAlias.mutate(
      { alias: alias.trim(), skill: skill.trim() },
      {
        onSuccess: () => {
          setAlias("");
          setSkill("");
        },
      },
    );
  }

  const all = aliases.data ?? [];

  return (
    <Card>
      <CardHeader title="Aliases" meta={aliases.data ? formatCount(all.length) : undefined} />
      <p className="mt-1 text-sm text-muted">
        Other spellings of a dictionary skill, like "k8s" for kubernetes. A resume or posting that
        uses the alias counts as the skill.
      </p>

      <form onSubmit={add} className="mt-4 flex flex-wrap gap-2">
        <input
          aria-label="Alias"
          value={alias}
          onChange={(e) => setAlias(e.target.value)}
          placeholder="Alias"
          className="input mt-0 min-w-32 flex-1"
        />
        <input
          aria-label="Means skill"
          value={skill}
          onChange={(e) => setSkill(e.target.value)}
          list="alias-skill-options"
          placeholder="Means (dictionary skill)"
          className="input mt-0 min-w-40 flex-1"
        />
        <datalist id="alias-skill-options">
          {(dict.data ?? []).map((s) => (
            <option key={s.name} value={s.name} />
          ))}
        </datalist>
        <Button type="submit" disabled={addAlias.isPending || !alias.trim() || !skill.trim()}>
          Add
        </Button>
      </form>
      {addAlias.isError ? <ErrorNote error={addAlias.error} /> : null}

      {aliases.isPending ? (
        <Loading label="Loading aliases…" />
      ) : aliases.isError ? (
        <ErrorNote error={aliases.error} />
      ) : all.length === 0 ? (
        <p className="mt-4 text-sm text-faint">No aliases yet.</p>
      ) : (
        <ul className="mt-4 max-h-72 divide-y divide-rule overflow-auto rounded-md border border-border">
          {all.map((a) => {
            const removing = removeAlias.isPending && removeAlias.variables === a.alias;
            return (
              <li
                key={a.alias}
                className="flex h-9 items-center justify-between px-3 text-sm hover:bg-raised"
              >
                <span className="min-w-0 truncate">
                  {a.alias} <span className="text-xs text-faint">→ {a.skill}</span>
                </span>
                <button
                  type="button"
                  onClick={() => removeAlias.mutate(a.alias)}
                  disabled={removing}
                  aria-label={`Remove alias ${a.alias}`}
                  className="flex h-6 w-6 items-center justify-center rounded text-faint transition-colors hover:bg-subtle hover:text-danger focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

export function Skills() {
  return (
    <section className="space-y-5">
      <PageHeader
        title="Skills"
        description="What every posting is matched against, and the vocabulary the resume parser knows."
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <ProfileSkills />
          <RoleKeywords />
          <Licenses />
        </div>
        <div className="space-y-4">
          <FieldPacks />
          <Dictionary />
          <Aliases />
        </div>
      </div>
    </section>
  );
}
