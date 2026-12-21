import { create } from "zustand";
import { api } from "../ipc/api";
import type { Drive, KnownFolder, SystemAppearance } from "../ipc/types";

import { t } from "../i18n";
interface SystemStore {
  known: Partial<Record<KnownFolder["id"], string>>;
  drives: Drive[];
  appearance: SystemAppearance | null;
  binCount: number;
  refreshDrives: () => Promise<void>;
  refreshBin: () => Promise<void>;
  init: () => Promise<void>;
}

export const useSystem = create<SystemStore>((set, get) => ({
  known: {},
  drives: [],
  appearance: null,
  binCount: 0,
  async refreshDrives() {
    try {
      set({ drives: await api.drives() });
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
