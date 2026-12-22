import { create } from "zustand";
import { api } from "../ipc/api";
import { ATTR, type FsError, type RawEntry } from "../ipc/types";
import { extOf, isItemList, isServerRoot, isShellPath, isVirtual, join, parent, rememberShell, samePath, shellId, shellName, shellPath, VIRTUAL } from "../lib/path";
import { recentEntries } from "../lib/recent";
import { pathsWithTag, pruneTags } from "../lib/tags";
import { everythingReady, useSearch } from "./search";
import { refreshBranches } from "./tree";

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
  /** Recent view: when the item was last opened (Unix ms). */
  opened?: number;
  /** List view: how many folders opened in place it lies in (see state/tree.ts). */
  depth?: number;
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

/** Reads in progress, so changes that arrive meanwhile lead to one more read instead of restarting it. */
const running = new Map<string, { path: string; done: Promise<void>; next?: Promise<void> }>();

export const useListing = create<ListingStore>((set, get) => ({
  byKey: {},
  load(key, path, opts) {
    const cur = running.get(key);
    if (opts?.soft && cur && samePath(cur.path, path)) {
      cur.next ??= cur.done.then(() => {
        const l = get().byKey[key];
        return l && samePath(l.path, path) ? get().load(key, path, opts) : undefined;
      });
      return cur.next;
    }
    const entry = { path, done: Promise.resolve() };
    running.set(key, entry);
    entry.done = readFolder(key, path, opts, set, get).finally(() => {
      if (running.get(key) === entry) running.delete(key);
    });
    return entry.done;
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

type SetState = (f: (s: ListingStore) => Partial<ListingStore>) => void;

async function readFolder(key: string, path: string, opts: { soft?: boolean } | undefined, set: SetState, get: () => ListingStore): Promise<void> {
  if (isItemList(path)) return loadItemList(key, path, set, get);
  if (isShellPath(path) || isServerRoot(path)) return loadOther(key, path, set, get);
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
}

const blank = (name: string, path: string, isDir: boolean, size = 0, modified = 0): FileItem => ({
  name,
  path,
  isDir,
  size,
  modified,
  created: 0,
  attrs: 0,
  link: 0,
  ext: isDir ? "" : extOf(name),
  hidden: false,
  system: false,
});

/** A device folder (MTP) through the shell, or the shares of `\\server`. */
async function loadOther(key: string, path: string, set: SetState, get: () => ListingStore) {
  const req = ++reqSeq;
  requests.set(key, req);
  const prev = get().byKey[key];
  set((s) => ({ byKey: { ...s.byKey, [key]: { path, items: prev && samePath(prev.path, path) ? prev.items : [], loading: true, error: null, version: prev?.version ?? 0, elapsedMs: 0 } } }));
  const t0 = performance.now();
  try {
    let items: FileItem[];
    if (isShellPath(path)) {
      // a folder typed or restored without passing through its parent: ask the shell for its name
      if (!shellName(path)) await api.shellInfo(shellId(path)).then((i) => rememberShell(path, i.name, VIRTUAL.thisPC)).catch(() => undefined);
      const list = await api.shellList(shellId(path));
      items = list.map((i) => {
        const p = i.isFileSystem && /^[a-z]:\\|^\\\\/i.test(i.id) ? i.id : shellPath(i.id);
        rememberShell(p, i.name, path);
        return blank(i.name, p, i.isFolder, Math.max(0, i.size), i.modified);
      });
    } else {
      const server = path.replace(/\\+$/, "");
      items = (await api.netShares(server.slice(2)))
        .filter((s) => s.isDisk)
        .map((s) => ({ ...blank(s.name, s.path, true), hidden: s.hidden }));
    }
    if (requests.get(key) !== req) return;
    set((s) => ({ byKey: { ...s.byKey, [key]: { path, items, loading: false, error: null, version: (s.byKey[key]?.version ?? 0) + 1, elapsedMs: Math.round(performance.now() - t0) } } }));
  } catch (e) {
    if (requests.get(key) !== req) return;
    set((s) => ({ byKey: { ...s.byKey, [key]: { path, items: [], loading: false, error: e as FsError, version: (s.byKey[key]?.version ?? 0) + 1, elapsedMs: 0 } } }));
  }
}

/** Recent (AUREL's own list + Windows Recent items) or a tag: real files from many folders. */
async function loadItemList(key: string, path: string, set: SetState, get: () => ListingStore) {
  const req = ++reqSeq;
  requests.set(key, req);
  const prev = get().byKey[key];
  set((s) => ({ byKey: { ...s.byKey, [key]: { path, items: prev && samePath(prev.path, path) ? prev.items : [], loading: true, error: null, version: prev?.version ?? 0, elapsedMs: 0 } } }));
  const t0 = performance.now();
  let paths: string[];
  let opened: number[] = [];
  if (path === VIRTUAL.recent) {
    const own = recentEntries();
    const windows = await api.recentItems(100).catch(() => []);
    const all = [...own.map((e) => ({ path: e.path, opened: e.opened })), ...windows.map((w) => ({ path: w.path, opened: w.opened }))].sort((a, b) => b.opened - a.opened);
    const seen = new Set<string>();
    const recent = all.filter((e) => !seen.has(e.path.toLowerCase()) && seen.add(e.path.toLowerCase())).slice(0, 150);
    paths = recent.map((e) => e.path);
    opened = recent.map((e) => e.opened);
  } else paths = pathsWithTag(path.slice(6));
  const stats = await api.statMany(paths).catch(() => paths.map(() => null));
  if (requests.get(key) !== req) return;
  const items: FileItem[] = [];
  const missing: string[] = [];
  stats.forEach((e, i) => {
    const dir = parent(paths[i]);
    if (!e || !dir) return void missing.push(paths[i]);
    items.push({ ...toItem(dir, e), location: dir, ...(opened.length ? { opened: opened[i] } : {}) });
  });
  if (path.startsWith("::tag:")) pruneTags(missing);
  set((s) => ({ byKey: { ...s.byKey, [key]: { path, items, loading: false, error: null, version: (s.byKey[key]?.version ?? 0) + 1, elapsedMs: Math.round(performance.now() - t0) } } }));
}

/** Reloads every open listing showing `path` (after an operation or a watcher event). */
export async function refreshPath(path: string): Promise<void> {
  const { byKey, load } = useListing.getState();
  // search results may contain the changed items too
  useSearch.getState().rerunAll();
  await Promise.all([refreshBranches(path), ...Object.entries(byKey).map(([key, l]) => (samePath(l.path, path) ? load(key, l.path, { soft: true }) : undefined))]);
}

const pace = new Map<string, { free: number; timer: boolean; reading: boolean; again: boolean }>();

/**
 * A folder on screen was changed by some program. It is read again at once, but a folder that keeps
 * changing (a download, a build) gets at most a fifth of the time: the longer a read takes, the
 * longer the pause after it.
 */
export function folderChanged(path: string) {
  const key = path.toLowerCase();
  if (pace.size > 200) pace.clear();
  const p = pace.get(key) ?? { free: 0, timer: false, reading: false, again: false };
  pace.set(key, p);
  if (p.reading) p.again = true;
  if (p.reading || p.timer) return;
  p.timer = true;
  window.setTimeout(async () => {
    p.timer = false;
    p.reading = true;
    const t0 = performance.now();
    await refreshPath(path).catch(() => undefined);
    const now = performance.now();
    p.reading = false;
    p.free = now + Math.min(5000, (now - t0) * 4);
    if (!p.again) return;
    p.again = false;
    folderChanged(path);
  }, Math.max(0, p.free - performance.now()));
}
