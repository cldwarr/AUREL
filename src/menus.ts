import {
  copyPaths,
  copySelection,
  ctx,
  deleteSelection,
  newFolder,
  newTextFile,
  openInNewWindow,
  openItem,
  openSelection,
  openWith,
  paste,
  pinToSidebar,
  properties,
  setSort,
  setView,
  startRename,
  toggleHidden,
  toggleQuickLook,
} from "./actions";
import { api } from "./ipc/api";
import { isVirtual } from "./lib/path";
import type { FileItem } from "./state/listing";
import { useSettings } from "./state/settings";
import { reportError, type MenuItem } from "./state/ui";
import { ws, type PaneId } from "./state/workspace";

import { plural, t } from "./i18n";
const RUNNABLE = new Set(["exe", "msi", "bat", "cmd", "ps1", "com"]);
const sep = (id: string): MenuItem => ({ id, label: "", separator: true });

/** Opens the full native Explorer menu (all shell extensions) at the given client point. */
export async function nativeMenu(pane: PaneId, items: FileItem[], clientX: number, clientY: number, extended = false) {
  const { path } = ctx(pane);
  if (isVirtual(path)) return;
  const dpr = window.devicePixelRatio;
  try {
    const out = await api.shellMenu({
      folder: path,
      paths: items.map((i) => i.path),
      extended,
      point: [Math.round(clientX * dpr), Math.round(clientY * dpr)],
    });
    if (out.type === "internal") {
      switch (out.value) {
        case "rename":
          return startRename();
        case "delete":
          return deleteSelection(extended, items);
        case "cut":
          return copySelection(true);
        case "copy":
          return copySelection(false);
        case "paste":
          return paste(items.length === 1 && items[0].isDir ? items[0].path : undefined);
        case "newfolder":
          return newFolder();
      }
    }
  } catch (e) {
    reportError(e, t("Context menu"));
  }
}

export function itemMenu(pane: PaneId, item: FileItem, selection: FileItem[], x: number, y: number): MenuItem[] {
  const many = selection.length > 1;
  const items: MenuItem[] = [];
  if (item.isDir) {
    items.push(
      { id: "open", label: t("Open"), run: () => (many ? openSelection() : openItem(item)) },
      { id: "tab", label: t("Open in New Tab"), shortcut: "Ctrl+Enter", run: () => selection.filter((i) => i.isDir).forEach((i) => ws().newTab(pane, i.path, { background: true })) },
      { id: "win", label: t("Open in New Window"), run: () => openInNewWindow(item.path) },
      ...(ws().dual ? [{ id: "other", label: t("Open in Other Pane"), run: () => ws().navigate(pane === "left" ? "right" : "left", item.path) }] : []),
    );
  } else {
    items.push(
      { id: "open", label: t("Open"), shortcut: "Enter", run: () => openSelection() },
      { id: "with", label: t("Open With…"), disabled: many, run: () => openWith(item.path) },
    );
    if (RUNNABLE.has(item.ext)) items.push({ id: "admin", label: t("Run as Administrator"), run: () => api.runAsAdmin(item.path).catch((e) => reportError(e)) });
  }
  items.push(
    { id: "ql", label: t("Quick Look"), shortcut: "Space", run: () => toggleQuickLook() },
    sep("s1"),
    { id: "cut", label: t("Cut"), shortcut: "Ctrl+X", run: () => copySelection(true) },
    { id: "copy", label: t("Copy"), shortcut: "Ctrl+C", run: () => copySelection(false) },
  );
  if (item.isDir && !many) items.push({ id: "paste", label: t("Paste into Folder"), shortcut: "", run: () => paste(item.path) });
  items.push(
    { id: "path", label: many ? t("Copy Paths") : t("Copy Path"), shortcut: "Ctrl+Shift+C", run: () => copyPaths() },
    sep("s2"),
    { id: "rename", label: many ? t("Rename {items}…", { items: plural(selection.length, "item") }) : t("Rename"), shortcut: "F2", run: () => startRename() },
    { id: "recycle", label: t("Move to Recycle Bin"), shortcut: "Del", run: () => deleteSelection(false) },
    { id: "delete", label: t("Delete Permanently"), shortcut: "Shift+Del", danger: true, run: () => deleteSelection(true) },
  );
  if (item.isDir && !many) items.push(sep("s3"), { id: "pin", label: t("Add to Favorites"), run: () => pinToSidebar(item.path) });
  items.push(
    sep("s4"),
    { id: "props", label: t("Properties"), shortcut: "Alt+Enter", run: () => properties(item.path) },
    { id: "more", label: t("Show More Options"), shortcut: "Shift+F10", run: () => void nativeMenu(pane, selection, x, y) },
  );
  return items;
}

export function backgroundMenu(pane: PaneId, x: number, y: number): MenuItem[] {
  const { path, tab } = ctx(pane);
  const s = useSettings.getState();
  const virtual = isVirtual(path);
  const viewItem = (id: "icons" | "list" | "details" | "columns" | "gallery", label: string): MenuItem => ({
    id: `v-${id}`,
    label,
    checked: tab.view === id,
    run: () => setView(id, pane),
  });
  const sortItem = (key: "name" | "modified" | "kind" | "size" | "created", label: string): MenuItem => ({
    id: `s-${key}`,
    label,
    checked: tab.sort.key === key,
    run: () => setSort(key, pane),
  });
  return [
    { id: "nf", label: t("New Folder"), shortcut: "Ctrl+Shift+N", disabled: virtual, run: () => newFolder() },
    { id: "nt", label: t("New Text Document"), disabled: virtual, run: () => newTextFile() },
    sep("a"),
    { id: "paste", label: t("Paste"), shortcut: "Ctrl+V", disabled: virtual, run: () => paste() },
    sep("b"),
    {
      id: "view",
      label: t("View"),
      submenu: [viewItem("icons", t("Icons")), viewItem("list", t("List")), viewItem("details", t("Details")), viewItem("columns", t("Columns")), viewItem("gallery", t("Gallery"))],
    },
    {
      id: "sort",
      label: t("Sort By"),
      submenu: [
        sortItem("name", t("Name")),
        sortItem("modified", t("Date Modified")),
        sortItem("created", t("Date Created")),
        sortItem("kind", t("Kind")),
        sortItem("size", t("Size")),
        sep("x"),
        { id: "ff", label: t("Folders First"), checked: s.foldersFirst, run: () => s.set({ foldersFirst: !s.foldersFirst }) },
      ],
    },
    { id: "hidden", label: t("Show Hidden Items"), shortcut: "Ctrl+H", checked: s.showHidden, run: () => toggleHidden() },
    { id: "ext", label: t("Show File Extensions"), checked: s.showExtensions, run: () => s.set({ showExtensions: !s.showExtensions }) },
    sep("c"),
    { id: "path", label: t("Copy Path"), disabled: virtual, run: () => copyPaths([path]) },
    { id: "pin", label: t("Add to Favorites"), disabled: virtual, run: () => pinToSidebar(path) },
    { id: "win", label: t("Open in New Window"), run: () => openInNewWindow(path) },
    { id: "explorer", label: t("Open in File Explorer"), disabled: virtual, run: () => api.openInExplorer(path).catch((e) => reportError(e)) },
    sep("d"),
    { id: "props", label: t("Properties"), disabled: virtual, run: () => properties(path) },
    { id: "more", label: t("Show More Options"), disabled: virtual, run: () => void nativeMenu(pane, [], x, y) },
  ];
}
