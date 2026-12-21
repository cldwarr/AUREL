import { create } from "zustand";
import { api } from "../ipc/api";
import { ATTR, type EverythingItem, type EverythingSort, type EverythingStatus, type FsError } from "../ipc/types";
import { extOf, join } from "../lib/path";
import type { FileItem } from "./listing";
import { settings } from "./settings";
import type { SortSpec } from "./workspace";

/** Where a search looks: the current folder and everything below it, or every indexed drive. */
export type SearchScope = "folder" | "all";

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
}

interface SearchStore {
  /** null until the first check */
  status: EverythingStatus | null;
  /** Recent queries, newest first. */
  history: string[];
  remember: (query: string) => void;
  forget: (query: string) => void;
  clearHistory: () => void;
  byTab: Record<string, SearchResult>;
  refreshStatus: () => Promise<EverythingStatus | null>;
  run: (tabId: string, req: SearchRequest, opts?: { immediate?: boolean }) => void;
  clear: (tabId: string) => void;
  /** Runs every active search again (after a file operation). */
  rerunAll: () => void;
}

export interface SearchRequest {
  query: string;
  scope: SearchScope;
  dir: string;
  sort: SortSpec;
}

const timers = new Map<string, number>();
const seqs = new Map<string, number>();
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

const signatureOf = (r: SearchRequest) => JSON.stringify([r.query.trim(), r.scope, r.scope === "folder" ? r.dir.toLowerCase() : "", r.sort.key, r.sort.dir]);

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

export const useSearch = create<SearchStore>((set, get) => ({
  status: null,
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
      const status = await api.everythingStatus();
      set({ status });
      return status;
    } catch {
      set({ status: null });
      return null;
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
    set((s) => ({ byTab: { ...s.byTab, [tabId]: { signature, items: current?.items ?? [], total: current?.total ?? 0, loading: true, error: null, elapsedMs: 0 } } }));
    const go = async () => {
      const t0 = performance.now();
      try {
        const status = get().status;
        const res = await api.everythingSearch({
          query: req.query,
          scope: req.scope === "folder" ? req.dir : null,
          sort: evSort(req.sort),
          maxResults: MAX_RESULTS,
          attributes: !!status?.attributes,
        });
        if (seqs.get(tabId) !== seq) return;
        set((s) => ({
          byTab: { ...s.byTab, [tabId]: { signature, items: res.items.map(toSearchItem), total: res.total, loading: false, error: null, elapsedMs: Math.round(performance.now() - t0) } },
        }));
      } catch (e) {
        if (seqs.get(tabId) !== seq) return;
        set((s) => ({ byTab: { ...s.byTab, [tabId]: { signature, items: [], total: 0, loading: false, error: e as FsError, elapsedMs: 0 } } }));
        // Everything may have been closed: re-check so the UI falls back to filtering
        void get().refreshStatus();
      }
    };
    if (opts?.immediate) void go();
    else timers.set(tabId, window.setTimeout(go, 120));
  },

  clear(tabId) {
    window.clearTimeout(timers.get(tabId));
    seqs.set(tabId, (seqs.get(tabId) ?? 0) + 1);
    lastRequest.delete(tabId);
    if (!get().byTab[tabId]) return;
    set((s) => {
      const { [tabId]: _, ...rest } = s.byTab;
      return { byTab: rest };
    });
  },

  rerunAll() {
    for (const [tabId, req] of lastRequest) get().run(tabId, req, { immediate: true });
  },
}));
