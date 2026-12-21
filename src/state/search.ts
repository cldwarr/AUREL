import { getCurrentWindow } from "@tauri-apps/api/window";
import { create } from "zustand";
import { api, nextJobId } from "../ipc/api";
import { ATTR, type EverythingItem, type EverythingSort, type EverythingStatus, type FsError, type IndexStatus } from "../ipc/types";
import { everythingSyntax, hasFilters, indexFilters, matchesFilters, type SearchFilters } from "../lib/searchFilters";
import { extOf, join } from "../lib/path";
import type { FileItem } from "./listing";
import { settings } from "./settings";
import type { SortSpec } from "./workspace";

/** Where a search looks: the current folder and everything below it, or everywhere the engine knows. */
export type SearchScope = "folder" | "all";

/** Which engine answered.
 *  everything – Everything (voidtools); index – AUREL's own index; windows – Windows Search;
 *  folder – a walk of the folder (nothing indexes it); content – text inside files;
 *  none – nothing can answer (scope "all" without Everything or the index). */
export type SearchEngine = "everything" | "index" | "windows" | "folder" | "content" | "none";

/** Results beyond this are not transferred; the status bar says how many there were. */
export const MAX_RESULTS = 5000;

export interface SearchResult {
  /** identifies the request the results belong to */
  signature: string;
  items: FileItem[];
  total: number;
  loading: boolean;
  error: FsError | null;
  elapsedMs: number;
  engine?: SearchEngine;
  /** stopped at a time or size limit: there may be more matches */
  incomplete?: boolean;
  /** content search: Windows Search answered too */
  windows?: boolean;
}

interface SearchStore {
  /** null until the first check */
  status: EverythingStatus | null;
  /** Everything was started and is loading its database */
  starting: boolean;
  index: IndexStatus | null;
  /** Recent queries, newest first. */
  history: string[];
  remember: (query: string) => void;
  forget: (query: string) => void;
  clearHistory: () => void;
  byTab: Record<string, SearchResult>;
  refreshStatus: () => Promise<EverythingStatus | null>;
  /** Starts an installed Everything in the tray and waits until it answers. */
  startEverything: () => Promise<void>;
  refreshIndex: () => Promise<void>;
  run: (tabId: string, req: SearchRequest, opts?: { immediate?: boolean }) => void;
  clear: (tabId: string) => void;
  /** Runs every active search again (after a file operation). */
  rerunAll: () => void;
}

export interface SearchRequest {
  /** what was typed */
  query: string;
  filters: SearchFilters;
  scope: SearchScope;
  dir: string;
  sort: SortSpec;
  contents: boolean;
}

const timers = new Map<string, number>();
const seqs = new Map<string, number>();
const jobs = new Map<string, number>();
const lastRequest = new Map<string, SearchRequest>();

function evSort(sort: SortSpec): EverythingSort {
  const asc = sort.dir === 1;
  switch (sort.key) {
    case "modified":
      return asc ? "modifiedAsc" : "modifiedDesc";
    case "size":
      return asc ? "sizeAsc" : "sizeDesc";
    case "kind":
      return asc ? "extensionAsc" : "extensionDesc";
    default:
      return asc ? "nameAsc" : "nameDesc";
  }
}

const signatureOf = (r: SearchRequest) =>
  JSON.stringify([r.query.trim(), r.filters, r.scope, r.scope === "folder" ? r.dir.toLowerCase() : "", r.sort.key, r.sort.dir, r.contents]);

export function toSearchItem(e: EverythingItem): FileItem {
  const isDrive = e.parent === "";
  const path = isDrive ? e.name : join(e.parent, e.name);
  const known = e.size >= 0;
  return {
    name: e.name,
    path,
    isDir: e.isDir,
    size: known ? e.size : 0,
    sizeKnown: e.isDir && known,
    modified: e.modified,
    created: 0,
    attrs: e.attributes || (e.isDir ? ATTR.DIRECTORY : 0),
    link: 0,
    ext: e.isDir ? "" : extOf(e.name),
    hidden: (e.attributes & ATTR.HIDDEN) !== 0,
    system: (e.attributes & ATTR.SYSTEM) !== 0 && (e.attributes & ATTR.HIDDEN) !== 0,
    location: e.parent,
  };
}

/** True when searches and folder sizes can go through Everything right now. */
export function everythingReady(status: EverythingStatus | null = useSearch.getState().status) {
  return !!status?.available && status.dbLoaded && settings().useEverything;
}

/** Everything is wanted and installed, but does not run: searches are slower and cover less. */
export function needsStart(status: EverythingStatus | null = useSearch.getState().status) {
  return !!status && status.installed && !status.available && settings().useEverything;
}
const STARTED_KEY = "aurel.everythingStarted";

/** True when AUREL's own index has something to search. */
export function indexReady(index: IndexStatus | null = useSearch.getState().index) {
  return !!index?.enabled && index.entries > 0;
}

const HISTORY_KEY = "aurel.searchHistory.v1";
const HISTORY_MAX = 20;
function loadHistory(): string[] {
  try {
    const h = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(h) ? h.filter((x) => typeof x === "string").slice(0, HISTORY_MAX) : [];
  } catch {
    return [];
  }
}
const saveHistory = (h: string[]) => localStorage.setItem(HISTORY_KEY, JSON.stringify(h));

type Answer = Pick<SearchResult, "items" | "total" | "engine" | "incomplete" | "windows">;

/** Asks the engines in order of preference. */
async function query(tabId: string, req: SearchRequest, status: EverythingStatus | null): Promise<Answer> {
  const text = req.query.trim();
  const scope = req.scope === "folder" ? req.dir : null;
  const sort = evSort(req.sort);
  // a folder walk for the previous request is of no use any more, whichever engine answers this one
  const prev = jobs.get(tabId);
  if (prev) void api.cancelJob(prev).catch(() => undefined);
  jobs.delete(tabId);
  const newJob = () => {
    const job = nextJobId();
    jobs.set(tabId, job);
    return job;
  };
  if (req.contents) {
    if (text.length < 2) return { items: [], total: 0, engine: "content" };
    const r = await api.contentSearch({ text, scope, maxResults: MAX_RESULTS, job: newJob() });
    let items = r.items.map(toSearchItem);
    if (hasFilters(req.filters)) items = items.filter((i) => matchesFilters(i, req.filters));
    return { items, total: items.length, engine: "content", incomplete: r.incomplete, windows: r.sources.includes("windows") };
  }
  if (everythingReady(status)) {
    const res = await api.everythingSearch({ query: [everythingSyntax(req.filters), text].filter(Boolean).join(" "), scope, sort, maxResults: MAX_RESULTS, attributes: !!status?.attributes });
    return { items: res.items.map(toSearchItem), total: res.total, engine: "everything" };
  }
  const q = { text, scope, sort, maxResults: MAX_RESULTS, ...indexFilters(req.filters) };
  if (indexReady()) {
    const r = await api.indexSearch(q);
    if (r.covered) return { items: r.items.map(toSearchItem), total: r.total, engine: "index" };
  }
  if (!scope) return { items: [], total: 0, engine: "none" };
  if (text && !hasFilters(req.filters)) {
    const r = await api.windowsSearch(text, scope, MAX_RESULTS).catch(() => null);
    if (r) return { items: r.items.map(toSearchItem), total: r.total, engine: "windows" };
  }
  const r = await api.folderSearch(q, newJob());
  return { items: r.items.map(toSearchItem), total: r.total, engine: "folder", incomplete: !r.complete };
}

export const useSearch = create<SearchStore>((set, get) => ({
  status: null,
  starting: false,
  index: null,
  byTab: {},
  history: loadHistory(),

  remember(query) {
    const q = query.trim();
    if (q.length < 2) return;
    const history = [q, ...get().history.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, HISTORY_MAX);
    set({ history });
    saveHistory(history);
  },
  forget(query) {
    const history = get().history.filter((x) => x !== query);
    set({ history });
    saveHistory(history);
  },
  clearHistory() {
    set({ history: [] });
    saveHistory([]);
  },

  async refreshStatus() {
    try {
      const before = everythingReady();
      const status = await api.everythingStatus();
      set({ status });
      // it has just become available: what a slower engine answered (or still looks for) is asked again
      if (!before && everythingReady()) get().rerunAll();
      else if (needsStart(status) && getCurrentWindow().label === "main" && !sessionStorage.getItem(STARTED_KEY)) void get().startEverything();
      return status;
    } catch {
      set({ status: null });
      return null;
    }
  },

  async startEverything() {
    if (get().starting) return;
    // once by itself: closed again on purpose, it stays closed until the button is used
    sessionStorage.setItem(STARTED_KEY, "1");
    set({ starting: true });
    try {
      await api.everythingStart();
      // a large database takes a few seconds to load
      for (let i = 0; i < 120 && !everythingReady(await get().refreshStatus()); i++) await new Promise((r) => setTimeout(r, 250));
    } catch (e) {
      console.warn("Everything was not started", e);
    } finally {
      set({ starting: false });
    }
  },

  async refreshIndex() {
    try {
      set({ index: await api.indexStatus() });
    } catch {
      set({ index: null });
    }
  },

  run(tabId, req, opts) {
    const signature = signatureOf(req);
    lastRequest.set(tabId, req);
    const current = get().byTab[tabId];
    if (current && current.signature === signature && !current.error && !opts?.immediate) return;
    window.clearTimeout(timers.get(tabId));
    const seq = (seqs.get(tabId) ?? 0) + 1;
    seqs.set(tabId, seq);
    // keep the previous results on screen while typing; only the spinner changes
    set((s) => ({ byTab: { ...s.byTab, [tabId]: { ...(current ?? { items: [], total: 0, elapsedMs: 0 }), signature, loading: true, error: null } } }));
    const go = async () => {
      const t0 = performance.now();
      try {
        const a = await query(tabId, req, get().status);
        if (seqs.get(tabId) !== seq) return;
        set((s) => ({ byTab: { ...s.byTab, [tabId]: { signature, ...a, loading: false, error: null, elapsedMs: Math.round(performance.now() - t0) } } }));
      } catch (e) {
        if (seqs.get(tabId) !== seq) return;
        if ((e as FsError)?.kind === "Cancelled") return;
        set((s) => ({ byTab: { ...s.byTab, [tabId]: { signature, items: [], total: 0, loading: false, error: e as FsError, elapsedMs: 0 } } }));
        // Everything may have been closed: re-check so the next search uses another engine
        void get().refreshStatus();
      }
    };
    if (opts?.immediate) void go();
    else timers.set(tabId, window.setTimeout(go, req.contents ? 450 : everythingReady(get().status) ? 30 : 120));
  },

  clear(tabId) {
    window.clearTimeout(timers.get(tabId));
    seqs.set(tabId, (seqs.get(tabId) ?? 0) + 1);
    const job = jobs.get(tabId);
    if (job) void api.cancelJob(job).catch(() => undefined);
    jobs.delete(tabId);
    lastRequest.delete(tabId);
    if (!get().byTab[tabId]) return;
    set((s) => {
      const { [tabId]: _, ...rest } = s.byTab;
      return { byTab: rest };
    });
  },

  rerunAll() {
    // content searches read files: too costly to repeat after every file operation
    for (const [tabId, req] of lastRequest) if (!req.contents) get().run(tabId, req, { immediate: true });
  },
}));

/** Pushes the index settings to the backend and keeps the status fresh. */
export async function configureIndex(home: string | undefined) {
  const s = settings();
  if (!home && !s.indexRoots.length) return;
  const roots = s.indexRoots.length ? s.indexRoots : [home!];
  const excluded = s.indexExcluded ?? (home ? [`${home}\\AppData\\Local\\Temp`] : []);
  try {
    useSearch.setState({ index: await api.indexConfigure({ enabled: s.useIndex, roots, excluded }) });
  } catch {
    /* backend not ready */
  }
}
