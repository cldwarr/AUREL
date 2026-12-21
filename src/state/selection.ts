import { create } from "zustand";

export interface Selection {
  selected: Set<string>; // item paths
  anchor: string | null;
  focus: string | null;
}

const empty = (): Selection => ({ selected: new Set(), anchor: null, focus: null });

interface SelectionStore {
  byTab: Record<string, Selection>;
  get: (tab: string) => Selection;
  set: (tab: string, sel: Selection) => void;
  clear: (tab: string) => void;
  select: (tab: string, path: string, mode: "replace" | "toggle" | "range", order?: string[]) => void;
  setMany: (tab: string, paths: string[], focus?: string | null) => void;
}

export const useSelection = create<SelectionStore>((set, get) => ({
  byTab: {},
  get: (tab) => get().byTab[tab] ?? empty(),
  set: (tab, sel) => set((s) => ({ byTab: { ...s.byTab, [tab]: sel } })),
  clear: (tab) => set((s) => ({ byTab: { ...s.byTab, [tab]: empty() } })),
  select(tab, path, mode, order) {
    const cur = get().get(tab);
    let next: Selection;
    if (mode === "toggle") {
      const selected = new Set(cur.selected);
      if (selected.has(path)) selected.delete(path);
      else selected.add(path);
      next = { selected, anchor: path, focus: path };
    } else if (mode === "range" && order && cur.anchor) {
      const a = order.indexOf(cur.anchor);
      const b = order.indexOf(path);
      if (a < 0 || b < 0) {
        next = { selected: new Set([path]), anchor: path, focus: path };
      } else {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        next = { selected: new Set(order.slice(lo, hi + 1)), anchor: cur.anchor, focus: path };
      }
    } else {
      next = { selected: new Set([path]), anchor: path, focus: path };
    }
    set((s) => ({ byTab: { ...s.byTab, [tab]: next } }));
  },
  setMany(tab, paths, focus) {
    const f = focus === undefined ? (paths[paths.length - 1] ?? null) : focus;
    set((s) => ({ byTab: { ...s.byTab, [tab]: { selected: new Set(paths), anchor: paths[0] ?? null, focus: f } } }));
  },
}));

const EMPTY = empty();
export const useTabSelection = (tab: string) => useSelection((s) => s.byTab[tab] ?? EMPTY);
