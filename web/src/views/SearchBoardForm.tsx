import { type FormEvent, useState } from "react";
import type { SearchBoardInput } from "../api";
import { Button, ErrorNote } from "../components/ui";
import { useSaveSearchBoard } from "../hooks";

const FIELDS = [
  { key: "name", label: "Board name", placeholder: "Example Jobs", required: true },
  {
    key: "url",
    label: "Search page URL",
    placeholder: "https://jobs.example.org/search",
    required: true,
  },
  { key: "keyword", label: "Keyword parameter", placeholder: "q", required: false },
  { key: "location", label: "Location parameter", placeholder: "location", required: false },
  { key: "remote", label: "Remote filter", placeholder: "remote=true", required: false },
] as const;

/** Add a search board, or edit the one with `id`. The board itself is never requested. */
export function SearchBoardForm({
  id,
  initial,
  onClose,
}: {
  id?: string;
  initial?: SearchBoardInput;
  onClose: () => void;
}) {
  const save = useSaveSearchBoard();
  const [values, setValues] = useState({
    name: "",
    url: "",
    keyword: "",
    location: "",
    remote: "",
    ...initial,
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const { name, url, ...filters } = values;
    const used = Object.fromEntries(Object.entries(filters).filter(([, v]) => v.trim()));
    save.mutate({ ...(id ? { id } : {}), board: { name, url, ...used } }, { onSuccess: onClose });
  }

  return (
    <form onSubmit={submit} className="mt-3 rounded-md border border-rule p-4 text-sm">
      <p className="text-muted">
        Run a search on the board, then copy the address of the results page. In an address like{" "}
        <code className="break-all">example.org/search?q=nurse&amp;remote=true</code>, the keyword
        parameter is <code>q</code> and the remote filter is <code>remote=true</code>. Leave a
        filter blank if the address doesn't show it.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {FIELDS.map((field) => (
          <label key={field.key} className={field.key === "url" ? "block sm:col-span-2" : "block"}>
            <span className="font-medium text-fg">{field.label}</span>
            <input
              type={field.key === "url" ? "url" : "text"}
              value={values[field.key]}
              onChange={(e) => setValues((v) => ({ ...v, [field.key]: e.target.value }))}
              placeholder={field.placeholder}
              required={field.required}
              autoCapitalize="off"
              spellCheck={false}
              className="input"
            />
          </label>
        ))}
      </div>
      {save.error ? (
        <div className="mt-3">
          <ErrorNote error={save.error} />
        </div>
      ) : null}
      <div className="mt-4 flex gap-2">
        <Button type="submit" disabled={save.isPending}>
          {id ? "Save" : "Add board"}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
