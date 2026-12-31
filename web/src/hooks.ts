import {
  type InfiniteData,
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  type ApplicationFilters,
  type ApplicationInput,
  type ApplicationStatus,
  api,
  type Credential,
  type MatchFilters,
  type MatchPage,
  type MatchSort,
  type PackMode,
  type SearchBoardInput,
  type SettingsUpdate,
  type UserAction,
} from "./api";

/** How long typing in a search box or dragging a slider waits before re-querying. */
export const INPUT_DEBOUNCE_MS = 250;

/** `value` once it has stopped changing for `ms`. */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** Cards per `/api/matches` request; "Show more" fetches the next page this size. */
export const MATCH_PAGE_SIZE = 50;

/** The filter part of a matches query key, with every default spelled out so equal filter sets
 *  share a cache entry. */
function matchesKey(minScore: number, filters: MatchFilters) {
  return {
    minScore,
    includeExpired: filters.includeExpired ?? false,
    includeDismissed: filters.includeDismissed ?? false,
    remoteOnly: filters.remoteOnly ?? false,
    country: filters.country ?? "",
    includeApplied: filters.includeApplied ?? false,
    onlyApplied: filters.onlyApplied ?? false,
    search: filters.search ?? "",
    hideUnlicensed: filters.hideUnlicensed ?? false,
  };
}

/**
 * The match list, one server page at a time: `fetchNextPage` asks for the next
 * `MATCH_PAGE_SIZE` cards after those already loaded, so nothing already shown is sent again.
 */
export function useMatches(
  minScore: number,
  filters: MatchFilters = {},
  sort: MatchSort = "score",
) {
  return useInfiniteQuery({
    // An object key (not a positional array) so adding/reordering a filter can't silently break
    // cache dedup, and devtools show self-documenting key/value pairs.
    queryKey: ["matches", { ...matchesKey(minScore, filters), sort }],
    queryFn: ({ pageParam }) =>
      api.getMatches(minScore, filters, { sort, offset: pageParam, limit: MATCH_PAGE_SIZE }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, page) => n + page.items.length, 0);
      return last.items.length > 0 && loaded < last.total ? loaded : undefined;
    },
    // A filter change keeps showing the current list until the new one arrives, instead of
    // blanking it to "Loading…" on every change.
    placeholderData: keepPreviousData,
  });
}

/** How many matches the filters select, without fetching any of them. */
export function useMatchCount(minScore: number, filters: MatchFilters = {}) {
  return useQuery({
    queryKey: ["matches", { ...matchesKey(minScore, filters), countOnly: true }],
    queryFn: () => api.getMatches(minScore, filters, { limit: 0 }),
    select: (page) => page.total,
  });
}

type MatchActionVars = { id: string; action: UserAction | null };

export function useMatchAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: MatchActionVars) => {
      if (vars.action) await api.setMatchAction(vars.id, vars.action);
      else await api.clearMatchAction(vars.id);
    },
    // Optimistically patch the posting's action across every cached matches query so the button
    // state flips instantly. Snapshot the prior cache for rollback on error.
    onMutate: async (vars: MatchActionVars) => {
      await qc.cancelQueries({ queryKey: ["matches"] });
      // List queries hold pages of matches; count queries hold one page with no items.
      const snapshot = qc.getQueriesData<MatchPage | InfiniteData<MatchPage>>({
        queryKey: ["matches"],
      });
      const patch = (page: MatchPage): MatchPage => ({
        ...page,
        items: page.items.map((m) =>
          m.posting.id === vars.id ? { ...m, action: vars.action } : m,
        ),
      });
      for (const [key, data] of snapshot) {
        if (!data) continue;
        qc.setQueryData(
          key,
          "pages" in data ? { ...data, pages: data.pages.map(patch) } : patch(data),
        );
      }
      return { snapshot };
    },
    onError: (_error, _vars, context) => {
      for (const [key, data] of context?.snapshot ?? []) qc.setQueryData(key, data);
    },
    // Re-sync with the server regardless of outcome (a successful write can change expiry/ordering
    // that the optimistic patch doesn't model).
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["matches"] });
      // Marking a match applied (or undoing it) opens/releases an application server-side.
      qc.invalidateQueries({ queryKey: ["applications"] });
    },
  });
}

export function useJobBoardFeeds() {
  return useQuery({ queryKey: ["job-board-feeds"], queryFn: api.getJobBoardFeeds });
}

export function useAddJobBoardFeed() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ url, name }: { url: string; name?: string }) => api.addJobBoardFeed(url, name),
    onSuccess: (feeds) => qc.setQueryData(["job-board-feeds"], feeds),
  });
}

export function useRemoveJobBoardFeed() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (url: string) => api.removeJobBoardFeed(url),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["job-board-feeds"] }),
  });
}

export function useCompanies() {
  return useQuery({ queryKey: ["companies"], queryFn: api.getCompanies });
}

export function useSearchLinks(opts: { keyword?: string; remote?: boolean }) {
  return useQuery({
    queryKey: ["search-links", opts.keyword ?? null, opts.remote ?? null],
    queryFn: () => api.getSearchLinks(opts),
    // Keep showing the last links while a new keyword loads, so the form isn't unmounted mid-typing.
    placeholderData: keepPreviousData,
  });
}

export function useMarkSearchLinkOpened() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.markSearchLinkOpened(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["search-links"] }),
  });
}

/** Add a search board, or save changes to one (when `id` is given). */
export function useSaveSearchBoard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, board }: { id?: string; board: SearchBoardInput }) =>
      id ? api.updateSearchBoard(id, board) : api.addSearchBoard(board),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["search-links"] }),
  });
}

export function useRemoveSearchBoard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.removeSearchBoard(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["search-links"] }),
  });
}

export function useManualReviewCompanies() {
  return useQuery({
    queryKey: ["companies", "manual-review"],
    queryFn: api.getManualReviewCompanies,
  });
}

export function useAllCompanies() {
  return useQuery({ queryKey: ["companies", "all"], queryFn: api.getAllCompanies });
}

export function useNeedsAttention() {
  return useQuery({ queryKey: ["companies", "needs-attention"], queryFn: api.getNeedsAttention });
}

export function useAddCompany() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ careersUrl, name }: { careersUrl: string; name?: string }) =>
      api.addCompany(careersUrl, name),
    onSuccess: (companies) => {
      qc.setQueryData(["companies"], companies);
      qc.invalidateQueries({ queryKey: ["companies", "all"] });
    },
  });
}

export function useRemoveCompany() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (careersUrl: string) => api.removeCompany(careersUrl),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["companies"] }),
  });
}

export function useProfile() {
  return useQuery({ queryKey: ["profile"], queryFn: api.getProfile });
}

export function useSettings() {
  return useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (update: SettingsUpdate) => api.putSettings(update),
    onSuccess: (data) => qc.setQueryData(["settings"], data),
  });
}

export function useUploadResume() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => api.uploadResume(file),
    onSuccess: (data) => {
      qc.setQueryData(["profile"], data);
      // Field-pack statuses count the profile's skills.
      qc.invalidateQueries({ queryKey: ["field-packs"] });
    },
  });
}

export function useUpdateProfileSkills() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (skills: string[]) => api.updateProfileSkills(skills),
    onSuccess: (profile) => {
      qc.setQueryData(["profile"], profile);
      qc.invalidateQueries({ queryKey: ["field-packs"] });
    },
  });
}

export function useUpdateCredentials() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (credentials: Credential[]) => api.updateCredentials(credentials),
    onSuccess: (profile) => {
      qc.setQueryData(["profile"], profile);
      // Each match's license check depends on the credentials.
      qc.invalidateQueries({ queryKey: ["matches"] });
    },
  });
}

export function useUpdateRoleKeywords() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (roleKeywords: string[]) => api.updateRoleKeywords(roleKeywords),
    onSuccess: (profile) => qc.setQueryData(["profile"], profile),
  });
}

export function useFieldPacks() {
  return useQuery({ queryKey: ["field-packs"], queryFn: api.getFieldPacks });
}

export function useSetFieldPackMode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, mode }: { id: string; mode: PackMode }) => api.setFieldPackMode(id, mode),
    onSuccess: (packs) => {
      qc.setQueryData(["field-packs"], packs);
      // Turning a suggested pack on adds its skills to the profile.
      qc.invalidateQueries({ queryKey: ["profile"] });
    },
  });
}

export function useSkills() {
  return useQuery({ queryKey: ["skills"], queryFn: api.getSkills });
}

export function useAddSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, category }: { name: string; category?: string }) =>
      api.addSkill(name, category),
    onSuccess: (skills) => {
      qc.setQueryData(["skills"], skills);
      // Adding a skill drops an alias of the same name.
      qc.invalidateQueries({ queryKey: ["skill-aliases"] });
      // Field packs count dictionary skills per category.
      qc.invalidateQueries({ queryKey: ["field-packs"] });
    },
  });
}

export function useRemoveSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.removeSkill(name),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["skills"] });
      qc.invalidateQueries({ queryKey: ["skill-aliases"] });
      qc.invalidateQueries({ queryKey: ["field-packs"] });
    },
  });
}

export function useSkillAliases() {
  return useQuery({ queryKey: ["skill-aliases"], queryFn: api.getSkillAliases });
}

export function useAddSkillAlias() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ alias, skill }: { alias: string; skill: string }) =>
      api.addSkillAlias(alias, skill),
    onSuccess: (aliases) => qc.setQueryData(["skill-aliases"], aliases),
  });
}

export function useRemoveSkillAlias() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (alias: string) => api.removeSkillAlias(alias),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["skill-aliases"] }),
  });
}

/** Poll the background scan status; refetch quickly while a scan is running, idle otherwise.
 *  Pass `{ enabled: false }` (e.g. a hidden/inactive tab) to keep the cached data readable while
 *  suppressing the polling interval. */
export function useScanStatus({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["scan-status"],
    queryFn: api.getScanStatus,
    refetchInterval: (query) => (enabled && query.state.data?.state === "running" ? 1000 : false),
  });
}

export function useLatestScan() {
  return useQuery({ queryKey: ["latest-scan"], queryFn: api.getLatestScan });
}

export function useVersion() {
  return useQuery({ queryKey: ["version"], queryFn: api.getVersion, staleTime: 60 * 60 * 1000 });
}

/**
 * The self-update job. Polls every second while an update runs or the server restarts onto it.
 * While restarting, the server goes away for a moment: failed polls keep the last ("restarting")
 * data, so polling continues until the new process answers.
 */
export function useUpdateJobStatus() {
  return useQuery({
    queryKey: ["update-status"],
    queryFn: api.getUpdateJobStatus,
    retry: false,
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return state === "running" || state === "restarting" ? 1000 : false;
    },
  });
}

export function useStartUpdate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.startUpdate,
    onSuccess: (status) => qc.setQueryData(["update-status"], status),
  });
}

export function useStartScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.startScan,
    // POST /api/scan returns as soon as the background job starts, so this status is always
    // "running" (or "idle" on a 409) — never "done". Scan completion is detected by useScanStatus's
    // poll and invalidates ["matches"] from Home, so there's nothing to refresh here.
    onSuccess: (status) => qc.setQueryData(["scan-status"], status),
  });
}

export function useRetryFailedScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.retryFailedScan,
    onSuccess: (status) => qc.setQueryData(["scan-status"], status),
  });
}

/** Poll the background deep-score status; refetch quickly while running, idle otherwise.
 *  Pass `{ enabled: false }` (e.g. a hidden/inactive tab) to keep the cached data readable while
 *  suppressing the polling interval. */
export function useScoreStatus({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["score-status"],
    queryFn: api.getScoreStatus,
    refetchInterval: (query) => (enabled && query.state.data?.state === "running" ? 1000 : false),
  });
}

/** Dry-run preview of a deep-score run (plan + cost estimate). Not auto-run — call `mutate`. */
export function useScorePreview() {
  return useMutation({ mutationFn: api.previewScore });
}

export function useStartDeepScore() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.startDeepScore,
    // Like the scan: the POST returns while still running, so completion + matches invalidation is
    // detected by the useScoreStatus poll (handled in the Home view's finishedAt effect).
    onSuccess: (status) => qc.setQueryData(["score-status"], status),
  });
}

export function useApplications(filters: ApplicationFilters = {}) {
  return useQuery({
    queryKey: [
      "applications",
      {
        archived: filters.archived ?? false,
        status: filters.status ?? "",
        search: filters.search ?? "",
      },
    ],
    queryFn: () => api.getApplications(filters),
  });
}

export function useApplicationStats() {
  return useQuery({ queryKey: ["applications", "stats"], queryFn: api.getApplicationStats });
}

/** Every application write refreshes applications (+ stats) and matches, since the two are linked. */
/**
 * Every application write refreshes applications (+ stats). Only writes that can link or unlink a
 * match (create with a posting, delete) also refresh the matches list, the largest payload.
 */
function useApplicationMutation<V, R>(
  fn: (vars: V) => Promise<R>,
  { affectsMatches = false }: { affectsMatches?: boolean } = {},
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["applications"] });
      if (affectsMatches) qc.invalidateQueries({ queryKey: ["matches"] });
    },
  });
}

export function useCreateApplication() {
  return useApplicationMutation(
    (input: ApplicationInput & { company: string; role: string }) => api.createApplication(input),
    { affectsMatches: true },
  );
}

export function useUpdateApplication() {
  return useApplicationMutation(
    ({
      id,
      ...patch
    }: ApplicationInput & { id: number; status?: ApplicationStatus; statusDate?: string }) =>
      api.updateApplication(id, patch),
  );
}

export function useAddApplicationNote() {
  return useApplicationMutation(({ id, content }: { id: number; content: string }) =>
    api.addApplicationNote(id, content),
  );
}

export function useArchiveApplication() {
  return useApplicationMutation(({ id, archived }: { id: number; archived: boolean }) =>
    archived ? api.archiveApplication(id) : api.unarchiveApplication(id),
  );
}

export function useRemoveApplication() {
  return useApplicationMutation((id: number) => api.removeApplication(id), {
    affectsMatches: true,
  });
}

export function useDocuments(applicationId: number) {
  return useQuery({
    queryKey: ["documents", applicationId],
    queryFn: () => api.getDocuments(applicationId),
  });
}

export function useNote(applicationId: number, documentId: number) {
  return useQuery({
    queryKey: ["documents", applicationId, documentId],
    queryFn: () => api.getNote(applicationId, documentId),
  });
}

function useDocumentMutation<V, R>(applicationId: number, fn: (vars: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["documents", applicationId], exact: true }),
  });
}

/** Save a note. The response is the saved note, so it seeds that note's cache instead of refetching. */
export function useSaveNote(applicationId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      vars: { documentId: number; content: string } | { name: string; content: string },
    ) =>
      "documentId" in vars
        ? api.updateNote(applicationId, vars.documentId, vars.content)
        : api.createNote(applicationId, vars.name, vars.content),
    onSuccess: (note) => {
      qc.setQueryData(["documents", applicationId, note.id], note);
      qc.invalidateQueries({ queryKey: ["documents", applicationId], exact: true });
    },
  });
}

export function useRemoveDocument(applicationId: number) {
  return useDocumentMutation(applicationId, (documentId: number) =>
    api.removeDocument(applicationId, documentId),
  );
}
