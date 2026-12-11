// TanStack Query over `api.ts`. Every library query lives under the "library" key, so the one
// `library-changed` listener (LibrarySync) refreshes them all. Mutations show their effect at once
// and put the cache back if the command fails.

import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import { setLocale, t } from "@/i18n";
import * as api from "./api";
import type {
  ApiError,
  DownloadStatus,
  Id,
  ItemDetail,
  ItemKind,
  ItemSummary,
  JobStatus,
  SearchQuery,
  Shelf,
  Source,
} from "./api";

export const keys = {
  boot: ["boot"] as const,
  job: ["job"] as const,
  library: ["library"] as const,
  status: ["library", "status"] as const,
  shelf: (shelf: Shelf, limit: number) => ["library", "shelf", shelf, limit] as const,
  items: (query: SearchQuery) => ["library", "items", query] as const,
  row: (query: SearchQuery) => ["library", "row", query] as const,
  facets: (kind: ItemKind | null) => ["library", "facets", kind] as const,
  item: (id: Id) => ["library", "item", id] as const,
  similar: (id: Id) => ["library", "similar", id] as const,
  exhibitions: ["library", "exhibitions"] as const,
  spotlight: ["library", "spotlight"] as const,
  cast: (id: Id) => ["library", "cast", id] as const,
  needsReview: ["library", "needs-review"] as const,
  notices: ["library", "notices"] as const,
  services: ["library", "services"] as const,
  ask: (text: string) => ["library", "ask", text] as const,
  // Under "library": what each found work's marks say changes with the library.
  find: (query: api.FindQuery) => ["library", "find", query] as const,
  work: (kind: string, tmdbId: number) => ["library", "work", kind, tmdbId] as const,
  cache: ["library", "cache"] as const,
  // Not under "library": detecting runs each tool, so a library change does not ask again.
  tools: ["tools"] as const,
  toolsDownload: ["tools-download"] as const,
  fullscreen: ["fullscreen"] as const,
};

const PAGE = 500;

/**
 * Mount once: the library's changes reach every query, and the window speaks the library's
 * language and writes its dates as it says, from the start and whenever they change.
 */
export function LibrarySync(): null {
  const client = useQueryClient();
  const status = useStatus().data;
  useEffect(() => {
    if (status !== undefined) setLocale(status.language, status.date_format);
  }, [status]);
  useEffect(() => {
    const off = api.onLibraryChanged(() => {
      void client.invalidateQueries({ queryKey: keys.library });
    });
    return () => {
      void off.then((f) => f());
    };
  }, [client]);
  return null;
}

/** Boot once: the status at start, the image folder and whether this is the first run. */
export function useBoot() {
  return useQuery({ queryKey: keys.boot, queryFn: api.boot, staleTime: Infinity });
}

export function useStatus() {
  return useQuery({ queryKey: keys.status, queryFn: api.status });
}

export function useShelf(shelf: Shelf, limit: number) {
  return useQuery({ queryKey: keys.shelf(shelf, limit), queryFn: () => api.shelf(shelf, limit) });
}

/** Several shelves at once, each a named shelf or one page of a search (Home's shelves). */
export function useRows(sources: ReadonlyArray<{ shelf: Shelf; limit: number } | { query: SearchQuery }>) {
  return useQueries({
    queries: sources.map((s) =>
      "shelf" in s
        ? { queryKey: keys.shelf(s.shelf, s.limit), queryFn: () => api.shelf(s.shelf, s.limit) }
        : { queryKey: keys.row(s.query), queryFn: () => api.search(s.query) },
    ),
  });
}

/**
 * Every item matching `query`, loaded in pages of 500 one after another; `items` is the pages so
 * far, flattened. With `enabled` false only what is cached is returned. A new query keeps showing
 * the last one's items until its own arrive, so a list that is re-sorted or filtered stays in
 * place (and keeps focus) meanwhile.
 */
export function useItems(query: Omit<SearchQuery, "limit" | "offset">, enabled = true) {
  const result = useInfiniteQuery({
    queryKey: keys.items(query),
    enabled,
    queryFn: ({ pageParam }) => api.search({ ...query, limit: PAGE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (last.length < PAGE ? undefined : all.length * PAGE),
    placeholderData: keepPreviousData,
  });
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = result;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const items = useMemo(() => result.data?.pages.flat() ?? [], [result.data]);
  return { ...result, items };
}

/** What a wall can be narrowed by; a library change refreshes it. */
export function useFacets(kind: ItemKind | null) {
  return useQuery({ queryKey: keys.facets(kind), queryFn: () => api.facets(kind), staleTime: ITEM_STALE });
}

/** Library changes refresh a record through `library-changed`; nothing else makes it stale. */
const ITEM_STALE = 10 * 60_000;

/**
 * One full record. With `fetch` false only what is cached is returned, so a screen can show a
 * record it has seen at once and ask for a new one only once focus has settled on it.
 */
/** The exhibitions hanging on Home. An agent hanging one from outside reaches the window through the library's change. */
export function useExhibitions() {
  return useQuery({ queryKey: keys.exhibitions, queryFn: api.exhibitions });
}

/** The work a curator put forward on Home, or null. An agent setting it reaches the window through the library's change. */
export function useSpotlight() {
  return useQuery({ queryKey: keys.spotlight, queryFn: api.spotlight });
}

/** The works in the library most like `id`, with what links each. */
export function useSimilar(id: Id) {
  return useQuery({ queryKey: keys.similar(id), queryFn: () => api.similar(id, 30) });
}

export function useItem(id: Id | null, fetch = true) {
  return useQuery({
    queryKey: keys.item(id ?? -1),
    queryFn: () => api.item(id!),
    enabled: id !== null && fetch,
    staleTime: ITEM_STALE,
  });
}

/** A work's cast with portraits. Portraits are fetched once and kept, so it is asked for only once per visit. */
export function useCast(id: Id, fetch = true) {
  return useQuery({ queryKey: keys.cast(id), queryFn: () => api.cast(id), enabled: fetch, staleTime: Number.POSITIVE_INFINITY });
}

/** The folders a full record's files are on, as the library knows them now; none until both are known. */
export function useItemSources(detail: ItemDetail | undefined): Source[] {
  const sources = useStatus().data?.sources;
  return useMemo(() => {
    const ids = new Set(detail?.files.map((f) => f.source_id));
    return sources?.filter((s) => ids.has(s.id)) ?? [];
  }, [detail, sources]);
}

/**
 * The drive a work waits for, read on demand: the folder of its first file on an offline source.
 * A show's files are its episodes': it waits for its next episode's drive.
 */
export function useOfflineDrive(): (id: Id) => Promise<string | undefined> {
  const client = useQueryClient();
  return useCallback(
    async function driveOf(id: Id): Promise<string | undefined> {
      const [detail, status] = await Promise.all([
        client.fetchQuery({ queryKey: keys.item(id), queryFn: () => api.item(id), staleTime: ITEM_STALE }),
        client.fetchQuery({ queryKey: keys.status, queryFn: api.status }),
      ]);
      const next = detail.next_episode;
      if (detail.files.length === 0 && next !== null) return driveOf(next.id);
      const ids = new Set(detail.files.map((f) => f.source_id));
      return status.sources.find((s) => ids.has(s.id) && !s.online)?.path;
    },
    [client],
  );
}

/** What Ask shows for some text: groups of works, each with a title and perhaps why it is there. */
export interface AskResult {
  groups: Array<{ title: string; reason?: string; items: ItemSummary[] }>;
}

/** The kinds Ask groups by, in order; seasons are reached through their shows. */
const ASK_GROUPS = [
  ["movie", "sections.movies"],
  ["show", "sections.shows"],
  ["episode", "sections.episodes"],
  ["other", "sections.other"],
] as const satisfies Array<[ItemKind, string]>;

/** The library search as Ask's groups, by kind; a kind with nothing found is left out. */
export function askGroups(items: ItemSummary[]): AskResult {
  return {
    groups: ASK_GROUPS.map(([kind, title]) => ({ title: t(title), items: items.filter((i) => i.kind === kind) })).filter(
      (g) => g.items.length > 0,
    ),
  };
}

/** How many works Ask asks the library for, of the titles and of the episodes each. */
const ASK_LIMIT = 40;

/**
 * Ask's results for `text` (already debounced): in this stage, the library search by kind. The
 * plain search finds titles (an episode's hit counts for its show), so episodes are asked apart. The
 * films on the owner's watchlist that they do not have are found too, after the ones they have.
 */
export function useAsk(text: string) {
  return useQuery({
    queryKey: keys.ask(text),
    queryFn: async (): Promise<AskResult> => {
      const [titles, episodes] = await Promise.all([
        api.search({ text, limit: ASK_LIMIT, with_wanted: true }),
        api.search({ text, kind: "episode", limit: ASK_LIMIT }),
      ]);
      return askGroups([...titles, ...episodes]);
    },
    enabled: text !== "",
    placeholderData: keepPreviousData,
  });
}

/** How many works Ask asks TMDB for. */
const FIND_LIMIT = 20;

/**
 * The films and shows on TMDB matching `text` (already debounced), for Ask's band of works not in
 * the library. Answers come from the core's cache when it has them, so a search asked again costs
 * nothing; a failure is not asked again until the text changes.
 */
export function useFind(text: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.find({ text, limit: FIND_LIMIT }),
    queryFn: () => api.find({ text, limit: FIND_LIMIT }),
    enabled: enabled && text !== "",
    placeholderData: keepPreviousData,
    staleTime: ITEM_STALE,
    retry: false,
  });
}

/** A work on TMDB as its room shows it. */
export function useWorkView(kind: "movie" | "show", tmdbId: number) {
  return useQuery({
    queryKey: keys.work(kind, tmdbId),
    queryFn: () => api.workView({ kind, tmdb_id: tmdbId }),
    staleTime: ITEM_STALE,
  });
}

/**
 * Keeps a record that has just gone (nothing holds the work any longer) as its work's room, so
 * the room shows at once, with nothing on it.
 */
export function useSeedRoom() {
  const client = useQueryClient();
  return useCallback(
    (d: ItemDetail, work: api.WorkRef) =>
      client.setQueryData<api.WorkView>(keys.work(work.kind, work.tmdb_id), {
        ...work,
        title: d.item.title,
        year: d.item.year,
        poster: d.item.poster,
        id: null,
        in_library: false,
        on_watchlist: false,
        watched: d.activity.watched,
        overview: d.item.overview ?? "",
        runtime_min: d.item.runtime_min,
        genres: d.item.genres,
        people: d.item.people,
        keywords: d.keywords,
        backdrop: d.item.backdrop,
      }),
    [client],
  );
}

/** How full the cache of TMDB's answers is, and its limit. */
export function useCacheStatus() {
  return useQuery({ queryKey: keys.cache, queryFn: api.cacheStatus });
}

/** Sets the cache's limit, or empties it (`mb` null); the cache's status comes back. */
export function useSetCache() {
  const client = useQueryClient();
  return useMutation<api.CacheStatus, ApiError, { mb: number | null }>({
    mutationFn: ({ mb }) => (mb === null ? api.clearCache() : api.setCacheLimit(mb)),
    onSuccess: (s) => client.setQueryData(keys.cache, s),
  });
}

/**
 * The media tools, detected afresh each time a screen showing them opens, and after a path is set
 * or a download ends. The notices are asked again with them: whether anything can play is one.
 */
export function useTools() {
  const client = useQueryClient();
  return useQuery({
    queryKey: keys.tools,
    queryFn: async () => {
      const tools = await api.detectTools();
      void client.invalidateQueries({ queryKey: keys.notices });
      return tools;
    },
    staleTime: 0,
    refetchOnMount: "always",
  });
}

/**
 * The mpv and ffmpeg download, kept current by the `tools-download` event, and `start`. Starting
 * shows at once, before the command answers. A finished download detects the tools again.
 */
export function useToolsDownload() {
  const client = useQueryClient();
  const { data } = useQuery({ queryKey: keys.toolsDownload, queryFn: api.toolsDownloadStatus, staleTime: Infinity });
  useEffect(() => {
    const off = api.onToolsDownload((s) => {
      client.setQueryData(keys.toolsDownload, s);
      if (s.outcome?.kind === "done") void client.invalidateQueries({ queryKey: keys.tools });
    });
    return () => {
      void off.then((f) => f());
    };
  }, [client]);
  const start = useCallback(() => {
    if (client.getQueryData<DownloadStatus>(keys.toolsDownload)?.running) return;
    client.setQueryData<DownloadStatus>(keys.toolsDownload, { running: true, step: { step: "checking" }, outcome: null });
    api.downloadTools().catch((e: unknown) => {
      client.setQueryData<DownloadStatus>(keys.toolsDownload, {
        running: false,
        step: null,
        outcome: { kind: "failed", error: api.isApiError(e) ? e : { kind: "io", code: null, params: {}, message: String(e) } },
      });
    });
  }, [client]);
  return { status: data ?? null, start };
}

/** Whether the window is full screen, read when asked; `set` changes it and reads it back. */
export function useFullscreen() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: keys.fullscreen, queryFn: api.windowIsFullscreen, staleTime: 0 });
  const set = useCallback(
    async (on: boolean) => {
      await api.windowFullscreen(on);
      await client.invalidateQueries({ queryKey: keys.fullscreen });
    },
    [client],
  );
  return { on: query.data, set };
}

export function useNeedsReview() {
  return useQuery({ queryKey: keys.needsReview, queryFn: api.needsReview });
}

/** What the library holds that wants the owner; a library change asks again. */
export function useLibraryNotices() {
  return useQuery({ queryKey: keys.notices, queryFn: api.notices });
}

/** Marks notices seen, unlit at once. */
export function useMarkNoticesSeen() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => api.markNoticesSeen(ids),
    onMutate: (ids) => {
      client.setQueryData<api.LibraryNotice[]>(keys.notices, (all) => all?.map((n) => (ids.includes(n.id) ? { ...n, seen: true } : n)));
    },
    onSettled: () => client.invalidateQueries({ queryKey: keys.notices }),
  });
}

/**
 * The services and where the owner stands with each; a library change refreshes it. A failure to
 * say counts as no service, and is not asked again each time a part that reads it mounts: screens
 * wait for the first answer, so asking again would send them back to waiting.
 */
/** Where Claude and ChatGPT stand with Exhibit. Asked again every few seconds while shown, since
 *  the owner presses Install in Claude, or restarts ChatGPT, away from this window. */
export function useChatApps() {
  return useQuery({ queryKey: ["chatApps"], queryFn: api.chatApps, refetchInterval: 3000 });
}

export function useServices() {
  return useQuery({ queryKey: keys.services, queryFn: api.services, staleTime: ITEM_STALE, retryOnMount: false });
}

/** What a service changes reaches every list, shelf and record, so each of these refreshes the library. */
function useServiceMutation<V, R = void>(run: (v: V) => Promise<R>) {
  const client = useQueryClient();
  return useMutation<R, ApiError, V>({
    mutationFn: run,
    onSuccess: () => client.invalidateQueries({ queryKey: keys.library }),
  });
}

/** Checks the name with the site, saves it and queues the first sync; resolves with how many recent diary entries it shows. */
export function useConnectService() {
  return useServiceMutation(({ id, username }: { id: string; username: string }) => api.connectService(id, username));
}

export function useSetServiceEnabled() {
  return useServiceMutation(({ id, on }: { id: string; on: boolean }) => api.setServiceEnabled(id, on));
}

export function useForgetService() {
  return useServiceMutation(({ id }: { id: string }) => api.forgetService(id));
}

/** Starts a sign-in: the code and where the owner approves it. Nothing changes until they do. */
export function useStartSignIn() {
  return useMutation<api.SignInView, ApiError, string>({ mutationFn: api.startSignIn });
}

export function useImportServiceExport() {
  return useServiceMutation(({ id, path }: { id: string; path: string }) => api.importServiceExport(id, path));
}

/** The worker's status, kept current by the `job-status` event; null until first known. */
export function useJobStatus(): JobStatus | null {
  const client = useQueryClient();
  const { data } = useQuery({ queryKey: keys.job, queryFn: api.jobStatus, staleTime: Infinity });
  useEffect(() => {
    const off = api.onJobStatus((s) => client.setQueryData(keys.job, s));
    return () => {
      void off.then((f) => f());
    };
  }, [client]);
  return data ?? null;
}

// Optimistic edits. A library query holds summaries (arrays, or pages of them), one detail, or
// a list of details; `edit` rewrites the item with the given id wherever it appears.

type Edit = { summary?: (s: ItemSummary) => ItemSummary; detail?: (d: ItemDetail) => ItemDetail };

const isSummary = (v: unknown): v is ItemSummary =>
  typeof v === "object" && v !== null && "id" in v && "available" in v && !("item" in v);
const isDetail = (v: unknown): v is ItemDetail =>
  typeof v === "object" && v !== null && "item" in v && "files" in v;
const isInfinite = (v: unknown): v is InfiniteData<ItemSummary[]> =>
  typeof v === "object" && v !== null && "pages" in v && "pageParams" in v;

function editData(data: unknown, id: Id, e: Edit): unknown {
  if (Array.isArray(data)) {
    return data.map((v: unknown) => editData(v, id, e));
  }
  if (isInfinite(data)) {
    return { ...data, pages: data.pages.map((p) => editData(p, id, e) as ItemSummary[]) };
  }
  if (isSummary(data)) {
    return data.id === id && e.summary ? e.summary(data) : data;
  }
  if (isDetail(data)) {
    const d = data.item.id === id && e.detail ? e.detail(data) : data;
    return {
      ...d,
      children: d.children.map((c) => editData(c, id, e) as ItemSummary),
      next_episode: d.next_episode && (editData(d.next_episode, id, e) as ItemSummary),
    };
  }
  return data;
}

type Snapshot = Array<[QueryKey, unknown]>;

async function applyEdit(client: QueryClient, id: Id, e: Edit): Promise<Snapshot> {
  await client.cancelQueries({ queryKey: keys.library });
  const before = client.getQueriesData({ queryKey: keys.library });
  client.setQueriesData({ queryKey: keys.library }, (data: unknown) => editData(data, id, e));
  return before;
}

function restore(client: QueryClient, snapshot: Snapshot | undefined) {
  for (const [key, data] of snapshot ?? []) client.setQueryData(key, data);
}

function useOptimistic<V extends { id: Id }>(
  run: (v: V) => Promise<void>,
  edit: (v: V) => Edit,
) {
  const client = useQueryClient();
  return useMutation<void, ApiError, V, Snapshot>({
    mutationFn: run,
    onMutate: (v) => applyEdit(client, v.id, edit(v)),
    onError: (_e, _v, snapshot) => restore(client, snapshot),
  });
}

export function useSetWatched() {
  return useOptimistic<{ id: Id; watched: boolean }>(
    ({ id, watched }) => api.setWatched(id, watched),
    ({ watched }) => ({
      summary: (s) => ({ ...s, watched, progress: watched ? null : s.progress }),
      detail: (d) => ({
        ...d,
        play: d.play && { ...d.play, watched },
        activity: { ...d.activity, watched, watched_choice: watched },
      }),
    }),
  );
}

export function useSetLoved() {
  return useOptimistic<{ id: Id; loved: boolean }>(
    ({ id, loved }) => api.setLoved(id, loved),
    ({ loved }) => ({
      summary: (s) => ({ ...s, loved }),
      detail: (d) => ({
        ...d,
        item: { ...d.item, loved },
        activity: { ...d.activity, loved, loved_choice: loved },
      }),
    }),
  );
}

export function useApplyMatch() {
  return useOptimistic<{ id: Id; tmdbId: number; kind: ItemKind }>(
    ({ id, tmdbId, kind }) => api.applyMatch(id, tmdbId, kind),
    ({ tmdbId }) => ({
      summary: (s) => ({ ...s, match_state: "manual" }),
      detail: (d) => ({
        ...d,
        item: { ...d.item, match_state: "manual", match_source: "manual", tmdb_id: tmdbId },
      }),
    }),
  );
}

/** On or off the watchlist. A work nothing holds any longer goes; its Details turn into its room. */
export function useSetWanted() {
  return useOptimistic<{ id: Id; on: boolean }>(
    async ({ id, on }) => void (await api.setWanted({ id }, on)),
    ({ on }) => ({
      detail: (d) => ({ ...d, activity: { ...d.activity, want_choice: on, on_watchlist: on && !d.activity.watched } }),
    }),
  );
}

/**
 * Marks a work Exhibit may hold no row for: on the watchlist (`want`), loved or watched. A row is
 * made for it first when needed, and its record read before this resolves, so Details can show
 * it at once. Resolves with the row, or null when the mark held nothing and it went.
 */
export function useMarkWork() {
  const client = useQueryClient();
  return useCallback(
    async (work: api.WorkRef, mark: api.Mark, on: boolean): Promise<Id | null> => {
      let id: Id | null;
      if (mark === "want") id = await api.setWanted(work, on);
      else {
        id = await api.resolve(work);
        await (mark === "love" ? api.setLoved(id, on) : api.setWatched(id, on));
      }
      if (id === null) return null;
      const row = id;
      try {
        await client.fetchQuery({ queryKey: keys.item(row), queryFn: () => api.item(row), staleTime: ITEM_STALE });
        return row;
      } catch {
        return null;
      }
    },
    [client],
  );
}

export function useMoveToOther() {
  return useOptimistic<{ id: Id }>(
    ({ id }) => api.moveToOther(id),
    () => ({
      summary: (s) => ({ ...s, kind: "other", match_state: "manual" }),
      detail: (d) => ({ ...d, item: { ...d.item, kind: "other", match_state: "manual" } }),
    }),
  );
}
