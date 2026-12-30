import { create } from "zustand";

export type ViewMode = "icons" | "list" | "details" | "columns" | "gallery";
export type ThemeChoice = "system" | "light" | "dark";
/** Colour scheme on top of light / dark (see tokens.css). */
export type Palette = "default" | "graphite" | "midnight" | "slate" | "sand" | "forest" | "lagoon" | "lavender" | "rose" | "oled";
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
  /** A pinned file (bookmark): clicking opens it instead of navigating. */
  file?: boolean;
}

export interface SidebarSection {
  id: string;
  title: string;
  items: SidebarLink[];
}

export interface Settings {
  theme: ThemeChoice;
  accent: string; // "system" or #rrggbb
  palette: Palette;
  /** Colour of folder icons: "accent" or #rrggbb. */
  folderColor: string;
  /** Colours given to single folders (lower-case path → #rrggbb). */
  folderColors: Record<string, string>;
  glass: boolean;
  /** UI language; changing it reloads the window (see i18n). */
  language?: "system" | "en" | "ru";
  /** With `glass`: Mica (tinted with the wallpaper) or Acrylic (see-through). */
  material: "mica" | "acrylic";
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
  topAddress: boolean;
  columns: ColumnConfig[];
  /** Favorites = known folders (ids) + pinned paths, in display order. */
  favorites: SidebarLink[];
  sections: SidebarSection[];
  /** Order of the sidebar's sections: "favorites", "locations", "tags" and ids of own ones. */
  sidebarOrder: string[];
  collapsed: Record<string, boolean>;
  confirmPermanentDelete: boolean;
  /** Double-clicking a .zip browses it like a folder instead of opening the default app. */
  openZipAsFolder: boolean;
  /** Look for new releases on GitHub at start and every 6 hours. */
  autoUpdate: boolean;
  columnWidth: number;
  restoreSession: boolean;
  /** The row of tabs: only while there are several, or always. */
  tabBar: "auto" | "always";
  /** Icons of the sidebar in the accent colour, or each folder in its own. */
  sidebarIcons: "accent" | "color";
  /** Markdown files are previewed as they are written, not as a page. */
  mdSource: boolean;
  /** Keys that open Quick open (see lib/keys), and whether they do so from other programs too. */
  quickOpenKey: string;
  quickOpenGlobal: boolean;
  /** Which defaults the saved settings have been brought up to. */
  revision: number;
  /** Use a running Everything (voidtools) for search and folder sizes. */
  useEverything: boolean;
  /** Colour tags: lower-case path → tag ids, and the original spelling of each path. */
  tags: Record<string, string[]>;
  tagPaths: Record<string, string>;
  /** Custom tag names (id → name). */
  tagNames: Record<string, string>;
  /** Remember opened files and visited folders for the Recent view. */
  trackRecent: boolean;
  /** AUREL's own name index (used when Everything is not running). */
  useIndex: boolean;
  /** Indexed folders; empty = the user profile. */
  indexRoots: string[];
  /** Folders left out of the index; null = the default (the user's Temp folder). */
  indexExcluded: string[] | null;
}

export const QUICK_OPEN_KEY = "Ctrl+KeyK";

const defaults: Settings = {
  theme: "system",
  accent: "system",
  palette: "default",
  folderColor: "accent",
  folderColors: {},
  glass: true,
  material: "mica",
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
  topAddress: false,
  columns: [
    { id: "name", width: 340, visible: true },
    { id: "size", width: 96, visible: true },
    { id: "kind", width: 150, visible: true },
    { id: "modified", width: 180, visible: true },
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
  sidebarOrder: ["favorites", "locations", "tags"],
  collapsed: {},
  confirmPermanentDelete: true,
  openZipAsFolder: true,
  autoUpdate: true,
  columnWidth: 240,
  restoreSession: true,
  tabBar: "auto",
  sidebarIcons: "accent",
  mdSource: false,
  quickOpenKey: QUICK_OPEN_KEY,
  quickOpenGlobal: false,
  revision: 2,
  useEverything: true,
  useIndex: true,
  tags: {},
  tagPaths: {},
  tagNames: {},
  trackRecent: true,
  indexRoots: [],
  indexExcluded: null,
};

const KEY = "aurel.settings.v1";

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const merged = { ...defaults, ...parsed };
    // 0.4: Name, Size, Kind, Date is the new order; one the user made stays
    if (!parsed.revision && merged.columns.map((c) => c.id).join() === "name,modified,kind,size,created,attrs")
      merged.columns = defaults.columns.map((d) => merged.columns.find((c) => c.id === d.id)!);
    // 0.5: Mica is the material of the window; Liquid Glass is gone
    if ((parsed.revision ?? 0) < 2) {
      merged.material = "mica";
      for (const gone of ["liquidScene", "liquidClarity"]) delete (merged as unknown as Record<string, unknown>)[gone];
    }
    merged.revision = defaults.revision;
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

// another AUREL window changed the settings: follow it
window.addEventListener("storage", (e) => {
  if (e.key === KEY && e.newValue) useSettings.setState(load());
});

let saveTimer: number | undefined;
useSettings.subscribe((s) => {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const { set: _s, reset: _r, ...data } = s;
    localStorage.setItem(KEY, JSON.stringify(data));
  }, 200);
});

export const settings = () => useSettings.getState();

/** Gives folders their own icon colour, or removes it (null). */
export function setFolderColor(paths: string[], color: string | null) {
  const next = { ...useSettings.getState().folderColors };
  for (const p of paths) {
    const key = p.toLowerCase();
    if (color) next[key] = color;
    else delete next[key];
  }
  useSettings.getState().set({ folderColors: next });
}
