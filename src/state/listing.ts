import { create } from "zustand";
import { api } from "../ipc/api";
import { ATTR, type FsError, type RawEntry } from "../ipc/types";
import { extOf, isVirtual, join, samePath } from "../lib/path";
import { everythingReady, useSearch } from "./search";

export interface FileItem {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified: number;
  created: number;
  attrs: number;
  link: number;
  ext: string;
  hidden: boolean;
  system: boolean;
  /** For folders: `size` holds the folder's total size (from Everything or a calculation). */
  sizeKnown?: boolean;
  /** Search results: the folder that contains the item. */
  location?: string;
}

export function toItem(dir: string, e: RawEntry): FileItem {
  return {
    name: e.n,
    path: join(dir, e.n),
    isDir: e.d,
    size: e.s,
    modified: e.m,
    created: e.c,
    attrs: e.a,
    link: e.l,
    ext: e.d ? "" : extOf(e.n),
    hidden: (e.a & ATTR.HIDDEN) !== 0,
    system: (e.a & ATTR.SYSTEM) !== 0 && (e.a & ATTR.HIDDEN) !== 0,
  };
}

export interface Listing {
  path: string;
  items: FileItem[];
  loading: boolean;
  error: FsError | null;
  /** increments on every completed load (used to keep selection / scroll stable) */
  version: number;
  elapsedMs: number;
}

interface ListingStore {
  byKey: Record<string, Listing>;
  load: (key: string, path: string, opts?: { soft?: boolean }) => Promise<void>;
  drop: (key: string) => void;
  /** Fills in folder sizes (lower-case name → bytes) for the listing of `path`. */
  applyFolderSizes: (key: string, path: string, sizes: Record<string, number>) => void;
}

const requests = new Map<string, number>();
let reqSeq = 0;

export const useListing = create<ListingStore>((set, get) => ({
  byKey: {},
  async load(key, path, opts) {
    if (isVirtual(path)) {
      set((s) => ({ byKey: { ...s.byKey, [key]: { path, items: [], loading: false, error: null, version: 0, elapsedMs: 0 } } }));
      return;
    }
    const req = ++reqSeq;
    requests.set(key, req);
    const prev = get().byKey[key];
    const soft = !!opts?.soft && prev && samePath(prev.path, path);
    set((s) => ({
      byKey: {
        ...s.byKey,
        [key]: {
          path,
          items: soft ? prev.items : [],
          loading: true,
          error: null,
          version: prev?.version ?? 0,
          elapsedMs: 0,
        },
      },
    }));
    const acc: FileItem[] = [];
    let lastFlush = performance.now();
    let flushedOnce = false;
    const flush = () => {
      if (requests.get(key) !== req) return;
      set((s) => ({ byKey: { ...s.byKey, [key]: { ...s.byKey[key], items: acc.slice() } } }));
    };
    try {
      const res = await api.listDir(path, (batch) => {
        if (requests.get(key) !== req) return;
        for (const e of batch) acc.push(toItem(path, e));
        // progressive rendering for huge folders (never for soft refreshes: avoids flicker).
        // The first batch is shown at once; after that, re-sorting a growing array costs more than
        // it gives on local disks, so intermediate updates only happen on slow (network) folders.
        const now = performance.now();
        if (!soft && (!flushedOnce || now - lastFlush > 600)) {
          flushedOnce = true;
          lastFlush = now;
          flush();
        }
      });
      if (requests.get(key) !== req) return;
      // a refresh keeps the folder sizes it already knows until fresh ones arrive (no flicker)
      if (soft && everythingReady()) {
        const known = new Map(prev.items.filter((i) => i.isDir && i.sizeKnown).map((i) => [i.name, i.size]));
        if (known.size)
          for (let i = 0; i < acc.length; i++) {
            const size = acc[i].isDir ? known.get(acc[i].name) : undefined;
            if (size !== undefined) acc[i] = { ...acc[i], size, sizeKnown: true };
          }
      }
      set((s) => ({
        byKey: {
          ...s.byKey,
          [key]: { path: res.path || path, items: acc, loading: false, error: null, version: (s.byKey[key]?.version ?? 0) + 1, elapsedMs: res.elapsedMs },
        },
      }));
    } catch (e) {
      if (requests.get(key) !== req) return;
      set((s) => ({ byKey: { ...s.byKey, [key]: { ...s.byKey[key], items: [], loading: false, error: e as FsError } } }));
    }
  },
  applyFolderSizes(key, path, sizes) {
    const l = get().byKey[key];
    if (!l || l.loading || !samePath(l.path, path)) return;
    let changed = false;
    const items = l.items.map((it) => {
      if (!it.isDir) return it;
      const size = sizes[it.name.toLowerCase()];
      if (size === undefined || (it.sizeKnown && it.size === size)) return it;
      changed = true;
      return { ...it, size, sizeKnown: true };
    });
    if (changed) set((s) => ({ byKey: { ...s.byKey, [key]: { ...l, items } } }));
  },
  drop(key) {
    requests.delete(key);
    set((s) => {
      const { [key]: _, ...rest } = s.byKey;
      return { byKey: rest };
    });
  },
}));

/** Reloads every open listing showing `path` (after an operation or a watcher event). */
export function refreshPath(path: string) {
  const { byKey, load } = useListing.getState();
  for (const [key, l] of Object.entries(byKey)) {
    if (samePath(l.path, path)) void load(key, l.path, { soft: true });
  }
  // search results may contain the changed items too
  useSearch.getState().rerunAll();
}
