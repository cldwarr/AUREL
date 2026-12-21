import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, Window } from "@tauri-apps/api/window";
import { create } from "zustand";
import type { SearchFilters } from "../lib/searchFilters";
import { settings, type ViewMode } from "./settings";

export type PaneId = "left" | "right";
/** "opened": order of the Recent view (when the item was last opened). */
export type SortKey = "name" | "modified" | "kind" | "size" | "created" | "opened";

export interface SortSpec {
  key: SortKey;
  dir: 1 | -1;
}

export interface Tab {
  id: string;
  history: string[];
  index: number;
  view: ViewMode;
  sort: SortSpec;
  query: string;
  /** where a search looks (Everything): this folder and below, or all drives */
  scope?: "folder" | "all";
  /** Kind / size / date filters of the search bar. */
  filters?: SearchFilters;
  /** Search inside files instead of names. */
  searchContents?: boolean;
  /** Search bar shown without a query (to use filters alone). */
  searchOpen?: boolean;
}

export interface Pane {
  id: PaneId;
  tabs: Tab[];
  active: string;
}

interface WorkspaceState {
  panes: Record<PaneId, Pane>;
  activePane: PaneId;
  dual: boolean;
  closed: { pane: PaneId; tab: Tab }[];
  splitRatio: number;
}

let seq = 0;
const tabId = () => `t${Date.now().toString(36)}${(seq++).toString(36)}`;

export function makeTab(path: string, view?: ViewMode): Tab {
  return { id: tabId(), history: [path], index: 0, view: view ?? settings().defaultView, sort: { key: "name", dir: 1 }, query: "", filters: undefined, searchOpen: false };
}

export const currentPath = (t: Tab) => t.history[t.index];

const SESSION_KEY = "aurel.session.v1";
const TAB_KEY = "aurel.tab.";

/** Leaves a tab for a window that is about to open; that window finds it under the returned key. */
export function handOffTab(tab: Tab): string {
  const key = crypto.randomUUID();
  localStorage.setItem(TAB_KEY + key, JSON.stringify(tab));
  return key;
}

function handedTab(): Tab | null {
  const key = new URLSearchParams(location.search).get("tab");
  const raw = key && localStorage.getItem(TAB_KEY + key);
  if (!raw) return null;
  localStorage.removeItem(TAB_KEY + key);
  try {
    return { ...(JSON.parse(raw) as Tab), id: tabId() };
  } catch {
    return null;
  }
}

function saved(raw: string | null): WorkspaceState | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as WorkspaceState;
    return s.panes?.left?.tabs?.length && s.panes?.right?.tabs?.length ? { ...s, closed: [] } : null;
  } catch {
    return null;
  }
}

function initial(startPath: string): WorkspaceState {
  const fresh: WorkspaceState = {
    panes: {
      left: (() => {
        const t = makeTab(startPath);
        return { id: "left", tabs: [t], active: t.id };
      })(),
      right: (() => {
        const t = makeTab(startPath);
        return { id: "right", tabs: [t], active: t.id };
      })(),
    },
    activePane: "left",
    dual: false,
    closed: [],
    splitRatio: 0.5,
  };
  // this window's own tabs, when the page is loaded again (a language change)
  const own = saved(sessionStorage.getItem(SESSION_KEY));
  if (own) return own;
  const handed = handedTab();
  if (handed) {
    const other = makeTab(currentPath(handed));
    return { ...fresh, panes: { left: { id: "left", tabs: [handed], active: handed.id }, right: { id: "right", tabs: [other], active: other.id } } };
  }
  const explicit = new URLSearchParams(location.search).get("path");
  if (explicit || !settings().restoreSession) return fresh;
  return saved(localStorage.getItem(SESSION_KEY)) ?? fresh;
}

interface WorkspaceStore extends WorkspaceState {
  init: (startPath: string) => void;
  navigate: (pane: PaneId, path: string, opts?: { replace?: boolean }) => void;
  back: (pane: PaneId) => void;
  forward: (pane: PaneId) => void;
  goHistory: (pane: PaneId, index: number) => void;
  newTab: (pane: PaneId, path: string, opts?: { background?: boolean; afterActive?: boolean }) => void;
  closeTab: (pane: PaneId, id: string) => void;
  duplicateTab: (pane: PaneId, id: string) => void;
  reopenClosed: () => void;
  activateTab: (pane: PaneId, id: string) => void;
  cycleTab: (pane: PaneId, delta: number) => void;
  moveTab: (pane: PaneId, id: string, toIndex: number) => void;
  moveTabToPane: (from: PaneId, id: string, to: PaneId, toIndex?: number) => void;
  /** Puts a tab from another window in, and shows it. */
  insertTab: (pane: PaneId, tab: Tab, index: number) => void;
  /** Takes a tab out for good (it lives on in another window). True when it was the window's last one. */
  detachTab: (pane: PaneId, id: string) => boolean;
  updateTab: (pane: PaneId, id: string, patch: Partial<Tab>) => void;
  setActivePane: (pane: PaneId) => void;
  toggleDual: () => void;
  setSplitRatio: (r: number) => void;
}

function patchPane(s: WorkspaceState, pane: PaneId, fn: (p: Pane) => Pane): Partial<WorkspaceState> {
  return { panes: { ...s.panes, [pane]: fn(s.panes[pane]) } };
}

function patchActiveTab(s: WorkspaceState, pane: PaneId, fn: (t: Tab) => Tab): Partial<WorkspaceState> {
  return patchPane(s, pane, (p) => ({ ...p, tabs: p.tabs.map((t) => (t.id === p.active ? fn(t) : t)) }));
}

export const useWorkspace = create<WorkspaceStore>((set, get) => ({
  ...initial(""),
  init: (startPath) => set(() => initial(startPath)),

  navigate: (pane, path, opts) =>
    set((s) =>
      patchActiveTab(s, pane, (t) => {
        if (currentPath(t) === path) return t;
        if (opts?.replace) {
          const history = [...t.history];
          history[t.index] = path;
          return { ...t, history, query: "", filters: undefined, searchOpen: false };
        }
        const history = [...t.history.slice(0, t.index + 1), path].slice(-100);
        const sort = path === "::recent" ? { key: "opened" as const, dir: -1 as const } : t.sort.key === "opened" ? { key: "name" as const, dir: 1 as const } : t.sort;
        return { ...t, history, index: history.length - 1, query: "", filters: undefined, searchOpen: false, sort };
      }),
    ),
  back: (pane) => set((s) => patchActiveTab(s, pane, (t) => (t.index > 0 ? { ...t, index: t.index - 1, query: "", filters: undefined, searchOpen: false } : t))),
  forward: (pane) =>
    set((s) => patchActiveTab(s, pane, (t) => (t.index < t.history.length - 1 ? { ...t, index: t.index + 1, query: "", filters: undefined, searchOpen: false } : t))),
  goHistory: (pane, index) =>
    set((s) => patchActiveTab(s, pane, (t) => (index >= 0 && index < t.history.length ? { ...t, index, query: "", filters: undefined, searchOpen: false } : t))),

  newTab: (pane, path, opts) =>
    set((s) =>
      patchPane(s, pane, (p) => {
        const cur = p.tabs.find((t) => t.id === p.active);
        const tab = makeTab(path, cur?.view);
        const at = opts?.afterActive === false ? p.tabs.length : p.tabs.findIndex((t) => t.id === p.active) + 1;
        const tabs = [...p.tabs];
        tabs.splice(at, 0, tab);
        return { ...p, tabs, active: opts?.background ? p.active : tab.id };
      }),
    ),
  closeTab: (pane, id) =>
    set((s) => {
      const p = s.panes[pane];
      const idx = p.tabs.findIndex((t) => t.id === id);
      if (idx < 0) return {};
      const closedTab = p.tabs[idx];
      const closed = [...s.closed, { pane, tab: closedTab }].slice(-25);
      if (p.tabs.length === 1) {
        // closing the last tab of the second pane closes the split; never leave a pane empty
        if (pane === "right" && s.dual) return { dual: false, activePane: "left", closed };
        const t = makeTab(currentPath(closedTab), closedTab.view);
        return { ...patchPane(s, pane, (pp) => ({ ...pp, tabs: [t], active: t.id })), closed };
      }
      const tabs = p.tabs.filter((t) => t.id !== id);
      const active = p.active === id ? tabs[Math.min(idx, tabs.length - 1)].id : p.active;
      return { ...patchPane(s, pane, (pp) => ({ ...pp, tabs, active })), closed };
    }),
  duplicateTab: (pane, id) =>
    set((s) =>
      patchPane(s, pane, (p) => {
        const idx = p.tabs.findIndex((t) => t.id === id);
        if (idx < 0) return p;
        const copy = { ...p.tabs[idx], id: tabId(), history: [...p.tabs[idx].history] };
        const tabs = [...p.tabs];
        tabs.splice(idx + 1, 0, copy);
        return { ...p, tabs, active: copy.id };
      }),
    ),
  reopenClosed: () =>
    set((s) => {
      const last = s.closed[s.closed.length - 1];
      if (!last) return {};
      const pane = last.pane === "right" && !s.dual ? "left" : last.pane;
      const tab = { ...last.tab, id: tabId() };
      return {
        ...patchPane(s, pane, (p) => ({ ...p, tabs: [...p.tabs, tab], active: tab.id })),
        closed: s.closed.slice(0, -1),
        activePane: pane,
      };
    }),
  activateTab: (pane, id) => set((s) => ({ ...patchPane(s, pane, (p) => ({ ...p, active: id })), activePane: pane })),
  cycleTab: (pane, delta) =>
    set((s) =>
      patchPane(s, pane, (p) => {
        const i = p.tabs.findIndex((t) => t.id === p.active);
        const n = p.tabs.length;
        return { ...p, active: p.tabs[(i + delta + n) % n].id };
      }),
    ),
  moveTab: (pane, id, toIndex) =>
    set((s) =>
      patchPane(s, pane, (p) => {
        const from = p.tabs.findIndex((t) => t.id === id);
        if (from < 0) return p;
        const tabs = [...p.tabs];
        const [t] = tabs.splice(from, 1);
        tabs.splice(Math.max(0, Math.min(toIndex > from ? toIndex - 1 : toIndex, tabs.length)), 0, t);
        return { ...p, tabs };
      }),
    ),
  moveTabToPane: (from, id, to, toIndex) => {
    if (from === to) return;
    const s = get();
    const tab = s.panes[from].tabs.find((t) => t.id === id);
    if (!tab) return;
    set((st) => {
      const src = st.panes[from];
      let srcTabs = src.tabs.filter((t) => t.id !== id);
      let srcActive = src.active;
      if (srcTabs.length === 0) {
        const t = makeTab(currentPath(tab), tab.view);
        srcTabs = [t];
        srcActive = t.id;
      } else if (src.active === id) srcActive = srcTabs[0].id;
      const dst = st.panes[to];
      const dstTabs = [...dst.tabs];
      dstTabs.splice(toIndex ?? dstTabs.length, 0, tab);
      return {
        panes: { ...st.panes, [from]: { ...src, tabs: srcTabs, active: srcActive }, [to]: { ...dst, tabs: dstTabs, active: tab.id } },
        activePane: to,
        dual: true,
      };
    });
  },
  insertTab: (pane, tab, index) =>
    set((s) => {
      const own = { ...tab, id: tabId() };
      return {
        ...patchPane(s, pane, (p) => {
          const tabs = [...p.tabs];
          tabs.splice(index, 0, own);
          return { ...p, tabs, active: own.id };
        }),
        activePane: pane,
      };
    }),
  detachTab: (pane, id) => {
    const s = get();
    const p = s.panes[pane];
    const at = p.tabs.findIndex((t) => t.id === id);
    if (at < 0) return false;
    if (p.tabs.length > 1) {
      const tabs = p.tabs.filter((t) => t.id !== id);
      const active = p.active === id ? tabs[Math.min(at, tabs.length - 1)].id : p.active;
      set(patchPane(s, pane, (pp) => ({ ...pp, tabs, active })));
      return false;
    }
    if (!s.dual) return true;
    // the other pane takes the whole window
    const rest = makeTab(currentPath(p.tabs[0]));
    const left = { ...(pane === "left" ? s.panes.right : s.panes.left), id: "left" as const };
    set({ panes: { left, right: { id: "right", tabs: [rest], active: rest.id } }, dual: false, activePane: "left" });
    return false;
  },
  updateTab: (pane, id, patch) =>
    set((s) => patchPane(s, pane, (p) => ({ ...p, tabs: p.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }))),
  setActivePane: (pane) => set((s) => (s.activePane === pane ? {} : { activePane: pane })),
  toggleDual: () => set((s) => ({ dual: !s.dual, activePane: s.dual ? "left" : s.activePane })),
  setSplitRatio: (r) => set({ splitRatio: Math.min(0.8, Math.max(0.2, r)) }),
}));

/** One window keeps the session for the next start: the main one, or any other once that is closed. */
let keeper = getCurrentWindow().label === "main";
if (!keeper) {
  const take = () => {
    keeper = true;
    save();
  };
  void Window.getByLabel("main").then((w) => !w && take());
  void listen("main-closed", take);
}
function save() {
  const { panes, activePane, dual, splitRatio } = useWorkspace.getState();
  const raw = JSON.stringify({ panes, activePane, dual, splitRatio, closed: [] });
  sessionStorage.setItem(SESSION_KEY, raw);
  if (keeper) localStorage.setItem(SESSION_KEY, raw);
}

let sessionTimer: number | undefined;
useWorkspace.subscribe(() => {
  clearTimeout(sessionTimer);
  sessionTimer = window.setTimeout(save, 300);
});

export const ws = () => useWorkspace.getState();

export function activeTabOf(pane: PaneId): Tab {
  const p = ws().panes[pane];
  return p.tabs.find((t) => t.id === p.active) ?? p.tabs[0];
}
