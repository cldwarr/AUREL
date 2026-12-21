import { create } from "zustand";
import { api } from "../ipc/api";
import type { Drive, KnownFolder, ShellItem, SystemAppearance } from "../ipc/types";
import { rememberShell, shellPath, VIRTUAL } from "../lib/path";

import { t } from "../i18n";
interface SystemStore {
  known: Partial<Record<KnownFolder["id"], string>>;
  drives: Drive[];
  /** Phones and cameras (MTP) under This PC. */
  devices: ShellItem[];
  appearance: SystemAppearance | null;
  binCount: number;
  refreshDrives: () => Promise<void>;
  refreshBin: () => Promise<void>;
  init: () => Promise<void>;
}

export const useSystem = create<SystemStore>((set, get) => ({
  known: {},
  drives: [],
  devices: [],
  appearance: null,
  binCount: 0,
  async refreshDrives() {
    try {
      set({ drives: await api.drives() });
      const devices = await api.shellDevices().catch(() => []);
      for (const d of devices) rememberShell(shellPath(d.id), d.name, VIRTUAL.thisPC);
      set({ devices });
    } catch (e) {
      console.error(e);
    }
  },
  async refreshBin() {
    try {
      const info = await api.recycleInfo();
      set({ binCount: info.items });
    } catch {
      /* ignore */
    }
  },
  async init() {
    const [known, appearance] = await Promise.all([api.knownFolders(), api.appearance()]);
    set({ known: Object.fromEntries(known.map((k) => [k.id, k.path])), appearance });
    void get().refreshDrives();
    void get().refreshBin();
  },
}));

export const sys = () => useSystem.getState();

/** Resolves sidebar pseudo-paths like `known:downloads`. */
export function resolveLink(path: string): string | undefined {
  if (path.startsWith("known:")) return sys().known[path.slice(6) as KnownFolder["id"]];
  return path;
}

const knownLabels: Record<string, string> = {
  home: t("Home"),
  desktop: t("Desktop"),
  downloads: t("Downloads"),
  documents: t("Documents"),
  pictures: t("Pictures"),
  music: t("Music"),
  videos: t("Videos"),
};

export function knownIdOf(path: string): string | undefined {
  const known = sys().known;
  const lower = path.toLowerCase().replace(/\\+$/, "");
  for (const [id, p] of Object.entries(known)) if (p && p.toLowerCase() === lower) return id;
  return undefined;
}

export function labelForPath(path: string): string | undefined {
  const id = knownIdOf(path);
  if (id) return knownLabels[id];
  const d = sys().drives.find((dr) => dr.path.toLowerCase() === path.toLowerCase().replace(/\\?$/, "\\"));
  if (d) return d.label ? `${d.label} (${d.letter}:)` : `${d.kind === "fixed" ? t("Local Disk") : t("Drive")} (${d.letter}:)`;
  return undefined;
}

export const knownLabel = (id: string) => knownLabels[id] ?? id;

/** Folders inside the user profile that Explorer draws with their own icon. */
const profileGlyphs: Record<string, string> = {
  contacts: "contacts",
  favorites: "favorites",
  links: "links",
  "saved games": "games",
  searches: "searches",
  "3d objects": "objects3d",
  onedrive: "cloud",
};
const picturesGlyphs: Record<string, string> = { screenshots: "screenshots", "camera roll": "screenshots", "saved pictures": "pictures" };

let glyphCache = new Map<string, string | undefined>();
let glyphCacheFor: unknown = null;

/** Emblem for special folders (known folders, profile folders such as Saved Games, Screenshots). */
export function folderGlyphOf(path: string): import("../components/FileIcon").FolderGlyph {
  const known = sys().known;
  if (glyphCacheFor !== known) {
    glyphCache = new Map();
    glyphCacheFor = known;
  }
  const lower = path.toLowerCase().replace(/\\+$/, "");
  if (glyphCache.has(lower)) return glyphCache.get(lower) as never;
  let out: string | undefined;
  for (const [id, p] of Object.entries(known)) if (p && p.toLowerCase() === lower) out = id;
  if (!out) {
    const cut = lower.lastIndexOf("\\");
    const parent = lower.slice(0, cut);
    const name = lower.slice(cut + 1);
    if (known.home && parent === known.home.toLowerCase()) out = profileGlyphs[name] ?? (name.startsWith("onedrive") ? "cloud" : undefined);
    else if (known.pictures && parent === known.pictures.toLowerCase()) out = picturesGlyphs[name];
  }
  if (glyphCache.size > 5000) glyphCache.clear();
  glyphCache.set(lower, out);
  return out as never;
}
