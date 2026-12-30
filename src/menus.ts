import { Copy, PencilLine, Scissors, Trash2 } from "lucide-react";
import { ui } from "./state/ui";
import { TAGS, tagName, tagsOf, toggleTag } from "./lib/tags";
import { createHardLink } from "./components/NtfsDetails";
import {
  canExtract,
  compressSelection,
  copyPaths,
  copyToFolder,
  extractArchive,
  extractSelectionHere,
  openLinkLocation,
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
  newSidebarSection,
  pinnedLink,
  pinToSidebar,
  properties,
  setSort,
  setView,
  startRename,
  unpin,
  toggleHidden,
  toggleQuickLook,
  canShare,
  goUp,
  refresh,
  shareItems,
} from "./actions";
import { api } from "./ipc/api";
import { comboLabel } from "./lib/keys";
import { archiveOf, basename, inArchive, isShellPath, isVirtual, parent } from "./lib/path";
import type { FileItem } from "./state/listing";
import { folderPalette } from "./lib/folderColors";
import { setFolderColor, useSettings, type ViewMode } from "./state/settings";
import { reportError, type MenuItem } from "./state/ui";
import { ws, type PaneId } from "./state/workspace";

import { plural, t } from "./i18n";
const RUNNABLE = new Set(["exe", "msi", "bat", "cmd", "ps1", "com"]);
const sep = (id: string): MenuItem => ({ id, label: "", separator: true });

/** Pins to the sidebar: to Favorites, or to one of the user's own sections when there are any. */
function pinItem(paths: string[]): MenuItem {
  const pinned = paths.map(pinnedLink);
  if (pinned.every((l) => l)) return { id: "pin", label: t("Unpin from Sidebar"), run: () => pinned.forEach((l) => unpin(l!.id)) };
  const { sections } = useSettings.getState();
  const label = t("Pin to Sidebar");
  if (!sections.length) return { id: "pin", label, run: () => void pinToSidebar(paths) };
  const to = (list: string, name: string): MenuItem => ({ id: `pin-${list}`, label: name, run: () => void pinToSidebar(paths, { list, before: null }) });
  return { id: "pin", label, submenu: [to("favorites", t("Favorites")), ...sections.map((s) => to(s.id, s.title)), sep("p"), { id: "pin-new", label: t("New Section…"), run: () => void newSidebarSection(paths) }] };
}

/** Opens the full native Explorer menu (all shell extensions) at the given client point. */
export async function nativeMenu(pane: PaneId, items: FileItem[], clientX: number, clientY: number, extended = false) {
  const { path } = ctx(pane);
  if (isVirtual(path)) return;
  const dpr = window.devicePixelRatio;
  try {
    const out = await api.shellMenu({
      folder: (items.length && parent(items[0].path)) || path,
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

/** Inside a browsed ZIP everything is read-only: open, copy out, extract. */
function archiveItemMenu(pane: PaneId, item: FileItem, selection: FileItem[]): MenuItem[] {
  const archive = archiveOf(item.path)!;
  const holder = parent(archive) ?? "";
  return [
    { id: "open", label: t("Open"), shortcut: "Enter", run: () => (selection.length > 1 ? openSelection() : openItem(item)) },
    ...(item.isDir ? [{ id: "tab", label: t("Open in New Tab"), run: () => ws().newTab(pane, item.path, { background: true }) }] : []),
    { id: "ql", label: t("Quick Look"), shortcut: "Space", run: () => toggleQuickLook() },
    sep("s1"),
    { id: "copy", label: t("Copy"), shortcut: "Ctrl+C", run: () => copySelection(false) },
    { id: "x-here", label: t("Extract to “{folder}”", { folder: basename(holder) || holder }), run: () => void extractSelectionHere(pane) },
  ];
}

export function itemMenu(pane: PaneId, item: FileItem, selection: FileItem[], x: number, y: number): MenuItem[] {
  if (archiveOf(item.path)) return archiveItemMenu(pane, item, selection);
  if (isShellPath(item.path)) return shellItemMenu(pane, item, selection);
  const many = selection.length > 1;
  // the four used most, always in the same place: at the top, right under the cursor
  const items: MenuItem[] = [
    {
      id: "quick",
      label: "",
      buttons: [
        { id: "cut", label: t("Cut"), icon: Scissors, title: `${t("Cut")} (Ctrl+X)`, run: () => void copySelection(true) },
        { id: "copy", label: t("Copy"), icon: Copy, title: `${t("Copy")} (Ctrl+C)`, run: () => void copySelection(false) },
        { id: "rename", label: t("Rename"), icon: PencilLine, title: `${many ? t("Rename {items}…", { items: plural(selection.length, "item") }) : t("Rename")} (F2)`, run: () => startRename() },
        { id: "recycle", label: t("Delete"), icon: Trash2, danger: true, title: `${t("Move to Recycle Bin")} (Del)`, run: () => void deleteSelection(false) },
      ],
    },
    sep("s0"),
  ];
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
    if (item.ext === "lnk" && !many) items.push({ id: "lnk-loc", label: t("Open File Location"), run: () => void openLinkLocation(item, pane) });
    if (RUNNABLE.has(item.ext)) items.push({ id: "admin", label: t("Run as Administrator"), run: () => api.runAsAdmin(item.path).catch((e) => reportError(e)) });
  }
  items.push({ id: "ql", label: t("Quick Look"), shortcut: "Space", run: () => toggleQuickLook() });
  if (!many && canExtract(item))
    items.push(
      sep("sx"),
      ...(item.ext === "zip" ? [{ id: "browse", label: t("Browse Archive"), run: () => ws().navigate(pane, item.path) }] : []),
      { id: "x-all", label: t("Extract All…"), run: () => void extractArchive(item.path, false, pane) },
      { id: "x-here", label: t("Extract Here"), run: () => void extractArchive(item.path, true, pane) },
    );
  items.push(sep("s1"));
  if (item.isDir && !many) items.push({ id: "paste", label: t("Paste into Folder"), shortcut: "", run: () => paste(item.path) });
  items.push(
    { id: "path", label: many ? t("Copy Paths") : t("Copy Path"), shortcut: "Ctrl+Shift+C", run: () => copyPaths() },
    { id: "delete", label: t("Delete Permanently"), shortcut: "Shift+Del", danger: true, run: () => deleteSelection(true) },
  );
  items.push(sep("s3"), pinItem(selection.map((i) => i.path)));
  {
    const tagged = (id: string) => selection.every((i) => tagsOf(i.path).includes(id));
    items.push({
      id: "tags",
      label: t("Tags"),
      swatches: TAGS.map((g) => ({ value: g.id, color: g.color, label: tagName(g.id), selected: tagged(g.id) })),
      onSwatch: (v) => v && toggleTag(selection.map((i) => i.path), v),
    });
  }
  const folders = selection.filter((i) => i.isDir);
  if (item.isDir && folders.length) {
    const colors = useSettings.getState().folderColors;
    const current = new Set(folders.map((f) => colors[f.path.toLowerCase()] ?? null));
    const one = current.size === 1 ? [...current][0] : undefined;
    items.push({
      id: "color",
      label: t("Folder Colour"),
      swatches: [
        { value: null, color: "transparent", label: t("Default"), selected: one === null },
        ...folderPalette.map((c) => ({ value: c.value, color: c.value, label: c.label, selected: one === c.value })),
      ],
      onSwatch: (v) => setFolderColor(folders.map((f) => f.path), v),
    });
  }
  if (canShare(selection)) items.push({ id: "share", label: t("Share"), run: () => shareItems(selection) });
  items.push({ id: "zip", label: t("Compress to ZIP"), run: () => void compressSelection(selection, pane) });
  if (!many && !item.isDir && !item.link) items.push({ id: "hardlink", label: t("Create Hard Link…"), run: () => void createHardLink(item) });
  if (folders.length) items.push({ id: "dupes", label: t("Find Duplicates…"), run: () => ui().set({ duplicates: folders.map((f) => f.path) }) });
  items.push(
    sep("s4"),
    { id: "props", label: many ? t("Properties of {items}", { items: plural(selection.length, "item") }) : t("Properties"), shortcut: "Alt+Enter", run: () => properties(item.path) },
    { id: "more", label: t("Show More Options"), shortcut: "Shift+F10", run: () => void nativeMenu(pane, selection, x, y) },
  );
  return items;
}

/** Items on a device (MTP): what the shell can do with them. */
function shellItemMenu(pane: PaneId, item: FileItem, selection: FileItem[]): MenuItem[] {
  const many = selection.length > 1;
  const items: MenuItem[] = [{ id: "open", label: t("Open"), shortcut: "Enter", disabled: many && !item.isDir, run: () => openItem(item) }];
  if (item.isDir) items.push({ id: "tab", label: t("Open in New Tab"), run: () => selection.filter((i) => i.isDir).forEach((i) => ws().newTab(pane, i.path, { background: true })) });
  items.push(
    sep("s1"),
    { id: "copy", label: t("Copy"), shortcut: "Ctrl+C", run: () => copySelection(false) },
    { id: "cut", label: t("Cut"), shortcut: "Ctrl+X", run: () => copySelection(true) },
    { id: "copyto", label: t("Copy to Folder…"), run: () => void copyToFolder(selection) },
    sep("s2"),
    { id: "delete", label: t("Delete"), shortcut: "Del", danger: true, run: () => deleteSelection(true, selection) },
  );
  return items;
}

/** The views, in the order of the toolbar; the compact list is a list with lower rows. */
export function viewMenu(pane: PaneId): MenuItem[] {
  const { tab } = ctx(pane);
  const item = (id: ViewMode, label: string, n: number): MenuItem => ({ id: `v-${id}`, label, shortcut: `Ctrl+${n}`, checked: tab.view === id, run: () => setView(id, pane) });
  return [item("icons", t("Icons"), 1), item("details", t("List"), 2), item("columns", t("Columns"), 3), item("gallery", t("Gallery"), 4), item("list", t("Compact List"), 5)];
}

function sortMenu(pane: PaneId): MenuItem[] {
  const { tab } = ctx(pane);
  const s = useSettings.getState();
  const item = (key: "name" | "modified" | "kind" | "size" | "created", label: string): MenuItem => ({ id: `s-${key}`, label, checked: tab.sort.key === key, run: () => setSort(key, pane) });
  return [
    item("name", t("Name")),
    item("kind", t("Kind")),
    item("modified", t("Date Modified")),
    item("created", t("Date Created")),
    item("size", t("Size")),
    sep("x"),
    { id: "ff", label: t("Folders First"), checked: s.foldersFirst, run: () => s.set({ foldersFirst: !s.foldersFirst }) },
  ];
}

/** The toolbar's sort button: the order, and what is shown. */
export function arrangeMenu(pane: PaneId): MenuItem[] {
  const s = useSettings.getState();
  return [
    ...sortMenu(pane),
    sep("y"),
    { id: "hidden", label: t("Show Hidden Items"), shortcut: "Ctrl+H", checked: s.showHidden, run: () => toggleHidden() },
    { id: "ext", label: t("Show File Extensions"), checked: s.showExtensions, run: () => s.set({ showExtensions: !s.showExtensions }) },
  ];
}

/** The toolbar's tag button: colour tags of the selection. */
export function tagMenu(selection: FileItem[]): MenuItem[] {
  return [
    {
      id: "tags",
      label: t("Tags"),
      swatches: TAGS.map((g) => ({ value: g.id, color: g.color, label: tagName(g.id), selected: selection.every((i) => tagsOf(i.path).includes(g.id)) })),
      onSwatch: (v) => v && toggleTag(selection.map((i) => i.path), v),
    },
  ];
}

/** The toolbar's "•••": what can be done with the selection, or with the folder and the window. */
export function moreMenu(pane: PaneId, x: number, y: number): MenuItem[] {
  const { path, selected } = ctx(pane);
  if (selected.length) return itemMenu(pane, selected[0], selected, x, y);
  const s = useSettings.getState();
  const folder = new Map(backgroundMenu(pane, x, y).map((i) => [i.id, i]));
  const some = (...ids: string[]) => ids.flatMap((id) => folder.get(id) ?? []).filter(i => !i.disabled);
  const create = some("nf", "nt", "paste");
  const location = some("path", "pin", "explorer", "props");
  return [
    ...(create.length ? [...create, sep("m1")] : []),
    { id: "tab", label: t("New Tab"), shortcut: "Ctrl+T", run: () => ws().newTab(pane, path) },
    ...some("win"),
    { id: "up", label: t("Up one level"), shortcut: "Alt+↑", disabled: isVirtual(path), run: () => goUp(pane) },
    { id: "refresh", label: t("Refresh"), shortcut: "F5", run: () => refresh(pane) },
    ...(location.length ? [sep("m2"), ...location] : []),
    sep("m3"),
    { id: "preview", label: t("Preview pane"), shortcut: "Alt+P", checked: s.showPreview, run: () => s.set({ showPreview: !s.showPreview }) },
    { id: "dual", label: t("Dual pane"), shortcut: "Ctrl+Shift+D", checked: ws().dual, run: () => ws().toggleDual() },
    { id: "tabs", label: t("Always show the tab bar"), checked: s.tabBar === "always", run: () => s.set({ tabBar: s.tabBar === "always" ? "auto" : "always" }) },
    { id: "find", label: t("Quick open"), shortcut: comboLabel(s.quickOpenKey), run: () => ui().set({ paletteOpen: true }) },
    { id: "settings", label: t("Settings"), shortcut: "Ctrl+,", run: () => ui().set({ settingsOpen: true }) },
  ];
}

export function backgroundMenu(pane: PaneId, x: number, y: number): MenuItem[] {
  const { path } = ctx(pane);
  const s = useSettings.getState();
  const zip = inArchive(path);
  const virtual = isVirtual(path) || zip;
  // device folders (MTP) accept new folders and pasted files through the shell
  const shell = isShellPath(path);
  const archive = zip ? path.replace(/^(.*?\.zip)(\\.*)?$/i, "$1") : "";
  const archiveItems: MenuItem[] = zip
    ? [
        { id: "x-all", label: t("Extract All…"), run: () => void extractArchive(archive, false, pane) },
        { id: "x-copy", label: t("Copy Path"), run: () => copyPaths([path]) },
        sep("z"),
      ]
    : [];
  return [
    ...archiveItems,
    { id: "nf", label: t("New Folder"), shortcut: "Ctrl+Shift+N", disabled: virtual && !shell, run: () => newFolder() },
    { id: "nt", label: t("New Text Document"), disabled: virtual, run: () => newTextFile() },
    sep("a"),
    { id: "paste", label: t("Paste"), shortcut: "Ctrl+V", disabled: virtual && !shell, run: () => paste() },
    sep("b"),
    { id: "view", label: t("View"), submenu: viewMenu(pane) },
    { id: "sort", label: t("Sort By"), submenu: sortMenu(pane) },
    { id: "hidden", label: t("Show Hidden Items"), shortcut: "Ctrl+H", checked: s.showHidden, run: () => toggleHidden() },
    { id: "ext", label: t("Show File Extensions"), checked: s.showExtensions, run: () => s.set({ showExtensions: !s.showExtensions }) },
    sep("c"),
    { id: "path", label: t("Copy Path"), disabled: virtual, run: () => copyPaths([path]) },
    ...(virtual ? [] : [pinItem([path])]),
    { id: "dupes", label: t("Find Duplicates in This Folder…"), disabled: virtual, run: () => ui().set({ duplicates: [path] }) },
    { id: "win", label: t("Open in New Window"), run: () => openInNewWindow(path) },
    { id: "explorer", label: t("Open in File Explorer"), disabled: virtual, run: () => api.openInExplorer(path).catch((e) => reportError(e)) },
    sep("d"),
    { id: "props", label: t("Properties"), disabled: virtual, run: () => properties(path) },
    { id: "more", label: t("Show More Options"), disabled: virtual, run: () => void nativeMenu(pane, [], x, y) },
  ];
}
