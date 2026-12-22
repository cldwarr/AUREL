/**
 * Folders opened in place in the list view (the triangle in front of a folder), per tab. Their items
 * go into the tab's visible items right below the folder (see `useVisibleItems`), so selection, the
 * keyboard, drag and drop and virtualization treat them like any other row.
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { create } from "zustand";
import { api } from "../ipc/api";
import { inArchive, isServerRoot, isVirtual, isWithin, samePath } from "../lib/path";
import { toItem, type FileItem } from "./listing";
import { everythingReady, useSearch } from "./search";
import { useSelection } from "./selection";
import { reportError } from "./ui";

interface Branch {
  path: string;
  depth: number;
  items: FileItem[];
}
/** What is open below `root`, the folder the tab shows; keys are lower-case paths. */
export interface Tree {
  root: string;
  open: Record<string, Branch>;
}

export const useTree = create<{ byTab: Record<string, Tree> }>(() => ({ byTab: {} }));

const keyOf = (path: string) => path.toLowerCase();
const watchKey = (path: string) => `${getCurrentWindow().label}:tree:${keyOf(path)}`;

function setTree(tab: string, tree: Tree | null) {
  const before = useTree.getState().byTab[tab];
  useTree.setState((s) => {
    const { [tab]: _, ...rest } = s.byTab;
    return { byTab: tree && Object.keys(tree.open).length ? { ...rest, [tab]: tree } : rest };
  });
  // folders no tab shows any more are not watched any more
  const { byTab } = useTree.getState();
  for (const key of Object.keys(before?.open ?? {})) if (!Object.values(byTab).some((t) => t.open[key])) void api.unwatchDir(watchKey(key)).catch(() => undefined);
}

async function read(path: string, depth: number, before?: Branch): Promise<FileItem[]> {
  const items: FileItem[] = [];
  await api.listDir(path, (batch) => {
    for (const e of batch) items.push({ ...toItem(path, e), depth });
  });
  if (!everythingReady() || inArchive(path)) return items;
  const known = new Map(before?.items.filter((i) => i.sizeKnown).map((i) => [i.name.toLowerCase(), i.size]));
  const sizes = useSearch.getState().status?.folderSizes ? await api.everythingFolderSizes(path).catch(() => ({}) as Record<string, number>) : {};
  return items.map((i) => {
    const size = i.isDir ? (sizes[i.name.toLowerCase()] ?? known.get(i.name.toLowerCase())) : undefined;
    return size === undefined ? i : { ...i, size, sizeKnown: true };
  });
}

/** Folders open in place where a tab shows a folder of the disk (or an archive). */
export const canOpenInPlace = (root: string) => !!root && !isVirtual(root) && !isServerRoot(root);

export const isOpen = (tab: string, path: string) => !!useTree.getState().byTab[tab]?.open[keyOf(path)];

export async function openBranch(tab: string, root: string, item: FileItem) {
  if (isOpen(tab, item.path)) return;
  try {
    const depth = (item.depth ?? 0) + 1;
    const items = await read(item.path, depth);
    const cur = useTree.getState().byTab[tab];
    const open = cur && samePath(cur.root, root) ? cur.open : {};
    setTree(tab, { root, open: { ...open, [keyOf(item.path)]: { path: item.path, depth, items } } });
    if (!inArchive(item.path)) void api.watchDir(watchKey(item.path), item.path).catch(() => undefined);
  } catch (e) {
    reportError(e);
  }
}

export function closeBranch(tab: string, path: string) {
  const cur = useTree.getState().byTab[tab];
  if (!cur) return;
  const { [keyOf(path)]: _, ...open } = cur.open;
  // a selection inside the closed folder moves to the folder
  const sel = useSelection.getState().get(tab);
  const inside = (p: string) => !samePath(p, path) && isWithin(p, path);
  if ([...sel.selected].some(inside) || (sel.focus && inside(sel.focus))) useSelection.getState().select(tab, path, "replace");
  setTree(tab, { ...cur, open });
}

/** The tab shows `root` now (null: it is closed): what was open under another folder is dropped. */
export function keepTree(tab: string, root: string | null) {
  const cur = useTree.getState().byTab[tab];
  if (cur && (!root || !samePath(cur.root, root))) setTree(tab, null);
}

/** `path` changed on the disk: reads it again wherever it is open. */
export async function refreshBranches(path: string) {
  const key = keyOf(path);
  const tabs = Object.entries(useTree.getState().byTab).filter(([, t]) => t.open[key]);
  if (!tabs.length) return;
  const items = await read(path, tabs[0][1].open[key].depth, tabs[0][1].open[key]).catch(() => null);
  for (const [tab] of tabs) {
    const cur = useTree.getState().byTab[tab];
    const branch = cur?.open[key];
    if (!branch) continue;
    if (!items) {
      closeBranch(tab, path); // gone
      continue;
    }
    const own = items.map((i) => (i.depth === branch.depth ? i : { ...i, depth: branch.depth }));
    setTree(tab, { ...cur, open: { ...cur.open, [key]: { ...branch, items: own } } });
  }
}
