import { create } from "zustand";

export type ViewMode = "icons" | "list" | "details" | "columns" | "gallery";
export type ThemeChoice = "system" | "light" | "dark";
export type ColumnId = "name" | "modified" | "kind" | "size" | "created" | "attrs" | "location";

export interface ColumnConfig {
  id: ColumnId;
  width: number;
  visible: boolean;
}

export interface SidebarLink {
  id: string;
  path: string;
  label?: string;
}

export interface SidebarSection {
  id: string;
  title: string;
  items: SidebarLink[];
}

export interface Settings {
  theme: ThemeChoice;
  accent: string; // "system" or #rrggbb
  glass: boolean;
  /** UI language; changing it reloads the window (see i18n). */
  language?: "system" | "en" | "ru";
  /** Backdrop behind the translucent sidebar: see-through Acrylic or wallpaper-tinted Mica. */
  material: "acrylic" | "mica";
  showHidden: boolean;
  showSystem: boolean;
  showExtensions: boolean;
  foldersFirst: boolean;
  defaultView: ViewMode;
  iconSize: number;
  showPreview: boolean;
  previewWidth: number;
  sidebarWidth: number;
  sidebarVisible: boolean;
  columns: ColumnConfig[];
  /** Favorites = known folders (ids) + pinned paths, in display order. */
  favorites: SidebarLink[];
  sections: SidebarSection[];
  collapsed: Record<string, boolean>;
  confirmPermanentDelete: boolean;
  columnWidth: number;
  restoreSession: boolean;
  /** Use a running Everything (voidtools) for search and folder sizes. */
  useEverything: boolean;
}

const defaults: Settings = {
  theme: "system",
  accent: "system",
  glass: true,
  material: "acrylic",
  showHidden: false,
  showSystem: false,
  showExtensions: true,
  foldersFirst: true,
  defaultView: "details",
  iconSize: 88,
  showPreview: false,
  previewWidth: 300,
  sidebarWidth: 220,
  sidebarVisible: true,
  columns: [
    { id: "name", width: 340, visible: true },
    { id: "modified", width: 180, visible: true },
    { id: "kind", width: 150, visible: true },
    { id: "size", width: 96, visible: true },
    { id: "created", width: 180, visible: false },
    { id: "attrs", width: 80, visible: false },
  ],
  favorites: [
    { id: "known:home", path: "known:home" },
    { id: "known:desktop", path: "known:desktop" },
    { id: "known:downloads", path: "known:downloads" },
    { id: "known:documents", path: "known:documents" },
    { id: "known:pictures", path: "known:pictures" },
    { id: "known:music", path: "known:music" },
    { id: "known:videos", path: "known:videos" },
  ],
  sections: [],
  collapsed: {},
  confirmPermanentDelete: true,
  columnWidth: 240,
  restoreSession: true,
  useEverything: true,
};

const KEY = "aurel.settings.v1";

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const merged = { ...defaults, ...parsed };
    // keep columns that were added in newer versions
    const ids = new Set(merged.columns.map((c) => c.id));
    merged.columns = [...merged.columns, ...defaults.columns.filter((c) => !ids.has(c.id))];
    return merged;
  } catch {
    return defaults;
  }
}

interface SettingsStore extends Settings {
  set: (patch: Partial<Settings>) => void;
  reset: () => void;
}

export const useSettings = create<SettingsStore>((set) => ({
  ...load(),
  set: (patch) => set(patch),
  reset: () => set(defaults),
}));

let saveTimer: number | undefined;
useSettings.subscribe((s) => {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const { set: _s, reset: _r, ...data } = s;
    localStorage.setItem(KEY, JSON.stringify(data));
  }, 200);
});

export const settings = () => useSettings.getState();
