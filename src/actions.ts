/**
 * Every user-facing operation lives here so that keyboard shortcuts, menus, toolbar and
 * drag & drop all share one implementation.
 */
import { noteOpened } from "./lib/recent";
import { moveTags } from "./lib/tags";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { create } from "zustand";
import { api } from "./ipc/api";
import type { Drive, FsError, OpKind } from "./ipc/types";
import { plural } from "./lib/format";
import { archiveOf, basename, inArchive, isArchiveName, isShellPath, isVirtual, isWithin, join, parent, samePath, shellId, stem, VIRTUAL, volumeOf } from "./lib/path";
import { refreshPath, useListing, type FileItem } from "./state/listing";
import { useSelection } from "./state/selection";
import { setFolderColor, settings, useSettings, type SidebarLink, type ViewMode } from "./state/settings";
import { addSection, placeLinks, type LinkSlot } from "./sidebarDrag";
import { resolveLink, sys } from "./state/system";
import { startArchiveJob, startTransfer } from "./state/transfers";
import { confirmDialog, promptDialog, reportError, ui } from "./state/ui";
import { visibleOf } from "./state/view";
import { activeTabOf, currentPath, ws, type PaneId, type SortKey } from "./state/workspace";

import { t } from "./i18n";
/** Locally known clipboard state (to dim cut items). */
export const useClip = create<{ paths: Set<string>; cut: boolean }>(() => ({ paths: new Set(), cut: false }));

export function ctx(pane: PaneId = ws().activePane) {
  const tab = activeTabOf(pane);
  const path = currentPath(tab);
  const sel = useSelection.getState().get(tab.id);
  const items = visibleOf(tab.id);
  let selected = items.filter((i) => sel.selected.has(i.path));
  // folders opened in place: what lies in a selected folder goes with it, not on its own as well
  if (selected.some((i) => i.depth)) {
    selected = selected.filter((i) => {
      if (!i.depth) return true;
      for (let p = parent(i.path), n = i.depth; p && n > 0; p = parent(p), n--) if (sel.selected.has(p)) return false;
      return true;
    });
  }
  return { pane, tab, path, sel, items, selected };
}

/* ---------------- navigation ---------------- */

export function navigate(path: string, pane: PaneId = ws().activePane) {
  ws().navigate(pane, path);
}

export function goUp(pane: PaneId = ws().activePane) {
  const { path, tab } = ctx(pane);
  const up = parent(path);
  if (!up) return;
  ws().navigate(pane, up);
  // select the folder we came from (Finder/Explorer behaviour)
  window.setTimeout(() => useSelection.getState().setMany(tab.id, [path]), 0);
}

/** Shell items copied with Ctrl+C (the Windows clipboard can't hold device items for AUREL). */
let shellClip: { ids: string[]; cut: boolean } | null = null;
const toShell = (p: string) => shellId(p);

/** "Copy to Folder…": asks for a destination (Downloads by default). Used for device items. */
export async function copyToFolder(items: FileItem[]) {
  const downloads = sys().known.downloads ?? "";
  const dest = await promptDialog({ title: t("Copy to Folder"), value: downloads, confirmLabel: t("Copy") });
  if (!dest?.trim()) return;
  try {
    const r = await api.resolvePath(dest.trim());
    await transfer("copy", items.map((i) => i.path), r.path);
  } catch (e) {
    reportError(e, t("Copy"));
  }
}

/** Copy or move through the shell: to, from or between devices (MTP). */
async function shellTransfer(sources: string[], dest: string, move: boolean) {
  try {
    await api.shellTransfer(sources.map(toShell), toShell(dest), move);
    refreshPath(dest);
    if (move) for (const d of new Set(sources.map((x) => parent(x)).filter(Boolean) as string[])) refreshPath(d);
  } catch (e) {
    reportError(e, move ? t("Move") : t("Copy"));
  }
}

export function openItem(item: FileItem, opts?: { newTab?: boolean; pane?: PaneId }) {
  const pane = opts?.pane ?? ws().activePane;
  if (isShellPath(item.path)) {
    if (item.isDir) {
      if (opts?.newTab) ws().newTab(pane, item.path, { background: true });
      else ws().navigate(pane, item.path);
      return;
    }
    // device files open from a temporary copy
    ui().toast(t("Copying “{name}” from the device…", { name: item.name }));
    api
      .shellOpenCopy(shellId(item.path))
      .then((local) => api.openPath(local))
      .catch((e) => reportError(e, t("Couldn't open “{name}”", { name: item.name })));
    return;
  }
  const browseZip = item.ext === "zip" && !archiveOf(item.path) && settings().openZipAsFolder;
  if (item.isDir || browseZip) {
    if (opts?.newTab) ws().newTab(pane, item.path, { background: true });
    else ws().navigate(pane, item.path);
    return;
  }
  if (archiveOf(item.path)) {
    // a file inside a ZIP opens from a temporary read-only copy
    api
      .archiveOpenCopy(item.path)
      .then((copy) => api.openPath(copy))
      .catch((e) => reportError(e, t("Couldn't open “{name}”", { name: item.name })));
    return;
  }
  if (item.ext === "lnk") {
    // a shortcut to a folder opens inside AUREL; anything else runs through the shell (with its arguments)
    api
      .readLink(item.path)
      .then((link) => {
        if (link.isDir && link.exists && !link.arguments) {
          if (opts?.newTab) ws().newTab(pane, link.path, { background: true });
          else ws().navigate(pane, link.path);
        } else if (link.path && !link.exists) {
          ui().toast(t("The shortcut's target “{path}” no longer exists.", { path: link.path }), "error");
        } else return api.openPath(item.path);
      })
      .catch((e) => reportError(e, t("Couldn't open “{name}”", { name: item.name })));
    return;
  }
  if (item.ext === "url") {
    api.openPath(item.path).catch((e) => reportError(e, t("Couldn't open")));
    return;
  }
  noteOpened(item.path, false);
  api.openPath(item.path).catch((e) => reportError(e, t("Couldn't open “{name}”", { name: item.name })));
}

export function openSelection(newTab = false) {
  const { selected } = ctx();
  if (selected.length === 1) return openItem(selected[0], { newTab });
  const folders = selected.filter((i) => i.isDir);
  for (const f of folders) ws().newTab(ws().activePane, f.path, { background: true });
  for (const f of selected.filter((i) => !i.isDir).slice(0, 16)) openItem(f);
}

export function refresh(pane: PaneId = ws().activePane) {
  const { tab, path } = ctx(pane);
  if (path === VIRTUAL.thisPC) void sys().refreshDrives();
  void useListing.getState().load(tab.id, path, { soft: true });
}

/* ---------------- selection ---------------- */

export function selectAll() {
  const { tab, items } = ctx();
  useSelection.getState().setMany(tab.id, items.map((i) => i.path), items[0]?.path ?? null);
}

export function invertSelection() {
  const { tab, items, sel } = ctx();
  useSelection.getState().setMany(tab.id, items.filter((i) => !sel.selected.has(i.path)).map((i) => i.path));
}

/* ---------------- clipboard ---------------- */

/** Items copied from inside a ZIP (kept here; the system clipboard gets their paths as text). */
let archiveClip: { paths: string[]; text: string } | null = null;

export async function copySelection(cut: boolean) {
  const { selected, path } = ctx();
  if (!selected.length) return;
  const paths = selected.map((i) => i.path);
  if (paths.some(isShellPath)) {
    shellClip = { ids: paths.map(toShell), cut };
    archiveClip = null;
    useClip.setState({ paths: new Set(cut ? paths : []), cut });
    await api.clipboardText(selected.map((i) => i.name).join("\r\n")).catch(() => undefined);
    ui().toast(t("Copied {items}", { items: plural(paths.length, "item") }));
    return;
  }
  shellClip = null;
  if (inArchive(path)) {
    if (cut) return readOnlyToast();
    const text = paths.join("\r\n");
    try {
      await api.clipboardText(text);
      archiveClip = { paths, text };
      useClip.setState({ paths: new Set(), cut: false });
      ui().toast(t("Copied {items}", { items: plural(paths.length, "item") }));
    } catch (e) {
      reportError(e, t("Clipboard"));
    }
    return;
  }
  archiveClip = null;
  try {
    await api.clipboardSet(paths, cut);
    useClip.setState({ paths: new Set(cut ? paths : []), cut });
    if (!cut) ui().toast(t("Copied {items}", { items: plural(paths.length, "item") }));
  } catch (e) {
    reportError(e, t("Clipboard"));
  }
}

export async function copyPaths(paths?: string[]) {
  const list = paths ?? ctx().selected.map((i) => i.path);
  const text = list.length ? list.join("\r\n") : ctx().path;
  try {
    await api.clipboardText(text);
    ui().toast(list.length > 1 ? t("Copied {n} paths", { n: list.length }) : t("Path copied"));
  } catch (e) {
    reportError(e);
  }
}

export async function paste(dest?: string) {
  const { path, pane } = ctx();
  const target = dest ?? path;
  if (isVirtual(target) && !isShellPath(target)) return;
  if (inArchive(target)) return readOnlyToast();
  try {
    const clip = await api.clipboardGet();
    // device items copied in AUREL (the clipboard then only holds their names)
    if (shellClip && (!clip || clip.paths.length === 0)) {
      const c = shellClip;
      if (c.cut) shellClip = null;
      await shellTransfer(c.ids, target, c.cut);
      return;
    }
    if (isShellPath(target)) {
      if (!clip || clip.paths.length === 0) return void ui().toast(t("Nothing to paste"));
      await shellTransfer(clip.paths, target, clip.cut);
      return;
    }
    if ((!clip || clip.paths.length === 0) && archiveClip) {
      await transfer("copy", archiveClip.paths, target, pane);
      return;
    }
    if (!clip || clip.paths.length === 0) {
      ui().toast(t("Nothing to paste"));
      return;
    }
    const op: OpKind = clip.cut ? "move" : "copy";
    await transfer(op, clip.paths, target, pane);
    if (clip.cut) {
      useClip.setState({ paths: new Set(), cut: false });
      await api.clipboardSet([], false).catch(() => undefined); // a cut can only be pasted once
    }
  } catch (e) {
    reportError(e, t("Paste"));
  }
}

/** Starts a copy/move and selects the results in the destination when it's visible. */
export async function transfer(op: OpKind, sources: string[], dest: string, selectInPane?: PaneId) {
  if (inArchive(dest)) return readOnlyToast();
  if (isShellPath(dest) || sources.some(isShellPath)) return shellTransfer(sources, dest, op === "move");
  // out of a browsed ZIP: always a copy (the archive stays untouched)
  const fromZip = sources.filter((s) => archiveOf(s));
  if (fromZip.length) {
    try {
      await startArchiveJob(api.archiveCopyOut(fromZip, dest), (report) => {
        refreshPath(dest);
        if (selectInPane && report.created.length) {
          const { tab, path } = ctx(selectInPane);
          if (samePath(path, dest)) window.setTimeout(() => useSelection.getState().setMany(tab.id, report.created), 250);
        }
      });
    } catch (e) {
      reportError(e, t("Extract"));
    }
    sources = sources.filter((s) => !archiveOf(s));
    if (!sources.length) return;
  }
  const valid = sources.filter((s) => !(op === "move" && parent(s) && samePath(parent(s)!, dest)));
  if (!valid.length) return;
  if (valid.some((s) => isWithin(dest, s))) {
    ui().toast(t("A folder can't be copied into itself."), "error");
    return;
  }
  if (op === "move" && (await api.needsConfirmation(valid))) {
    const ok = await confirmDialog({
      title: t("Move system items?"),
      message: t("Some items are in a protected Windows folder. Moving them may break installed apps."),
      confirmLabel: t("Move"),
      danger: true,
    });
    if (!ok) return;
  }
  await startTransfer(op, valid, dest, (report) => {
    refreshPath(dest);
    if (op === "move") for (const s of valid) refreshPath(parent(s) ?? "");
    if (selectInPane && report.created.length) {
      const { tab, path } = ctx(selectInPane);
      if (samePath(path, dest)) window.setTimeout(() => useSelection.getState().setMany(tab.id, report.created), 250);
    }
  });
}

/** Explorer's default drop effect: move within a volume, copy across volumes; Ctrl copies, Shift moves. */
export function dropOp(sources: string[], dest: string, e: { ctrlKey: boolean; shiftKey: boolean }): OpKind {
  if (e.ctrlKey) return "copy";
  if (e.shiftKey) return "move";
  return sources.every((s) => volumeOf(s) === volumeOf(dest)) ? "move" : "copy";
}

/* ---------------- delete ---------------- */

export async function deleteSelection(permanent: boolean, items?: FileItem[]) {
  const list = items ?? ctx().selected;
  if (!list.length) return;
  if (list.some((i) => archiveOf(i.path))) return readOnlyToast();
  if (list.some((i) => isShellPath(i.path))) {
    // the shell asks for confirmation itself (devices have no Recycle Bin)
    try {
      if (await api.shellDelete(list.map((i) => toShell(i.path)))) ui().toast(t("Deleted {items}", { items: plural(list.length, "item") }), "success");
    } catch (e) {
      reportError(e, t("Delete"));
    }
    for (const d of new Set(list.map((i) => parent(i.path)).filter(Boolean) as string[])) refreshPath(d);
    return;
  }
  const paths = list.map((i) => i.path);
  const what = list.length === 1 ? `“${list[0].name}”` : plural(list.length, "item");
  try {
    const protectedItems = await api.needsConfirmation(paths);
    if (permanent) {
      if (settings().confirmPermanentDelete || protectedItems) {
        const ok = await confirmDialog({
          title: t("Permanently delete {what}?", { what }),
          message: protectedItems
            ? t("These items are in a protected Windows folder. Deleting them may damage Windows or installed apps. This can't be undone.")
            : t("This item will be deleted immediately. You can't undo this action."),
          confirmLabel: t("Delete"),
          danger: true,
        });
        if (!ok) return;
      }
      try {
        await api.deletePermanent(paths);
      } catch (e) {
        return reportError(e, t("Delete"), () => api.elevatedOp("delete", paths).then(() => refreshParents(paths)));
      }
      ui().toast(t("Deleted {what}", { what }));
    } else {
      if (protectedItems) {
        const ok = await confirmDialog({
          title: t("Move {what} to the Recycle Bin?", { what }),
          message: t("These items are in a protected Windows folder. Removing them may break installed apps."),
          confirmLabel: t("Move to Recycle Bin"),
          danger: true,
        });
        if (!ok) return;
      }
      try {
        await api.recycle(paths);
      } catch (e) {
        return reportError(e, t("Delete"), () =>
          api.elevatedOp("recycle", paths).then(() => {
            refreshParents(paths);
            void sys().refreshBin();
          }),
        );
      }
      void sys().refreshBin();
      ui().toast(t("Moved {what} to the Recycle Bin", { what }), "info", { label: t("Undo"), run: () => void undoRecycle(paths) });
    }
    const dirs = new Set(paths.map((p) => parent(p) ?? ""));
    dirs.forEach((d) => refreshPath(d));
  } catch (e) {
    reportError(e, t("Delete"));
  }
}

function refreshParents(paths: string[]) {
  new Set(paths.map((p) => parent(p) ?? "")).forEach((d) => d && refreshPath(d));
}

async function undoRecycle(paths: string[]) {
  try {
    const bin = await api.recycleList();
    const wanted = new Set(paths.map((p) => p.toLowerCase()));
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const it of bin) {
      const orig = join(it.originalFolder, it.name).toLowerCase();
      if (wanted.has(orig) && !seen.has(orig)) {
        seen.add(orig); // newest first: restore the most recent deletion only
        ids.push(it.id);
      }
    }
    if (!ids.length) return ui().toast(t("Nothing to undo"));
    await api.recycleRestore(ids);
    void sys().refreshBin();
    new Set(paths.map((p) => parent(p) ?? "")).forEach((d) => refreshPath(d));
  } catch (e) {
    reportError(e, t("Undo"));
  }
}

/* ---------------- create / rename ---------------- */

async function reloadAndSelect(tabId: string, dir: string, created: string, rename: boolean) {
  await useListing.getState().load(tabId, dir, { soft: true });
  useSelection.getState().setMany(tabId, [created]);
  if (rename) ui().set({ renaming: { tab: tabId, path: created } });
}

export async function newFolder() {
  const { path, tab } = ctx();
  if (isShellPath(path)) {
    const name = await promptDialog({ title: t("New folder"), value: t("New folder"), confirmLabel: t("Create") });
    if (!name?.trim()) return;
    try {
      await api.shellNewFolder(shellId(path), name.trim());
      refreshPath(path);
    } catch (e) {
      reportError(e, t("New folder"));
    }
    return;
  }
  if (isVirtual(path)) return;
  if (inArchive(path)) return readOnlyToast();
  try {
    const created = await api.createFolder(path);
    await reloadAndSelect(tab.id, path, created, true);
  } catch (e) {
    reportError(e, t("New folder"), () => api.elevatedOp("newFolder", [], path, t("New folder")).then(() => refreshPath(path)));
  }
}

export async function newTextFile() {
  const { path, tab } = ctx();
  if (isVirtual(path)) return;
  if (inArchive(path)) return readOnlyToast();
  try {
    const created = await api.createFile(path, "New Text Document.txt");
    await reloadAndSelect(tab.id, path, created, true);
  } catch (e) {
    reportError(e, t("New file"));
  }
}

export function startRename() {
  const { tab, sel, selected, path } = ctx();
  if (inArchive(path)) return readOnlyToast();
  if (selected.length > 1) return ui().set({ batchRename: selected });
  const target = sel.focus && sel.selected.has(sel.focus) ? sel.focus : selected[0]?.path;
  if (target) ui().set({ renaming: { tab: tab.id, path: target } });
}

export async function commitRename(tabId: string, item: FileItem, newName: string) {
  ui().set({ renaming: null });
  const name = newName.trim();
  if (!name || name === item.name) return;
  const dir = parent(item.path)!;
  try {
    const renamed = await api.rename(item.path, name);
    // a coloured folder keeps its colour under the new name
    const color = item.isDir ? useSettings.getState().folderColors[item.path.toLowerCase()] : undefined;
    if (color) {
      setFolderColor([item.path], null);
      setFolderColor([renamed], color);
    }
    moveTags(item.path, renamed);
    // the item may lie in another folder than the one shown: a search result, a folder opened in place
    const shown = useListing.getState().byKey[tabId]?.path;
    if (shown && samePath(shown, dir)) await useListing.getState().load(tabId, dir, { soft: true });
    else await refreshPath(dir);
    useSelection.getState().setMany(tabId, [renamed]);
  } catch (e) {
    reportError(e, t("Rename"), () => api.elevatedOp("rename", [item.path], undefined, name).then(() => refreshPath(dir)));
  }
}

/* ---------------- archives ---------------- */

export function readOnlyToast() {
  ui().toast(t("Archives open read-only. Extract the archive to change its contents."));
}

/** "Extract All" (into a new folder next to the archive) or "Extract Here". */
export async function extractArchive(archive: string, here: boolean, pane: PaneId = ws().activePane) {
  const dest = parent(archive);
  if (!dest) return;
  try {
    await startArchiveJob(api.archiveExtract(archive, dest, here), (report) => {
      if (report.cancelled || !report.created.length) return;
      refreshPath(dest);
      const { tab, path } = ctx(pane);
      if (samePath(path, dest)) window.setTimeout(() => useSelection.getState().setMany(tab.id, report.created), 250);
    });
  } catch (e) {
    reportError(e, t("Extract"));
  }
}

/** Copies the selected items out of the browsed ZIP into the folder that holds the archive. */
export async function extractSelectionHere(pane: PaneId = ws().activePane) {
  const { selected, path } = ctx(pane);
  const archive = archiveOf(selected[0]?.path ?? "") ?? (inArchive(path) ? path.replace(/^(.*?\.zip)(\\.*)?$/i, "$1") : null);
  const dest = archive && parent(archive);
  if (!dest) return;
  const items = selected.length ? selected.map((i) => i.path) : [];
  try {
    if (items.length) await startArchiveJob(api.archiveCopyOut(items, dest));
    else await extractArchive(archive, false, pane);
    ui().toast(t("Extracting to “{dest}”", { dest: basename(dest) }));
  } catch (e) {
    reportError(e, t("Extract"));
  }
}

/** Compresses the selection into a new ZIP in the current folder and starts renaming it. */
export async function compressSelection(items?: FileItem[], pane: PaneId = ws().activePane) {
  const { selected, path, tab } = ctx(pane);
  const list = items ?? selected;
  if (!list.length || isVirtual(path)) return;
  if (inArchive(path)) return readOnlyToast();
  const first = list[0];
  const name = `${list.length === 1 ? (first.isDir ? first.name : stem(first.name)) : basename(path) || stem(first.name)}.zip`;
  try {
    await startArchiveJob(api.archiveCreate(list.map((i) => i.path), path, name), (report) => {
      const created = report.created[0];
      if (!created || report.cancelled) return;
      if (samePath(ctx(pane).path, path)) void reloadAndSelect(tab.id, path, created, true);
      else refreshPath(path);
    });
  } catch (e) {
    reportError(e, t("Compress"));
  }
}

export const canExtract = (item: FileItem) => !item.isDir && !archiveOf(item.path) && isArchiveName(item.name);

/* ---------------- shell ---------------- */

export function properties(path?: string) {
  const { selected } = ctx();
  // several selected items share one sheet (totals, common attributes), like Explorer
  if ((!path || selected.some((i) => i.path === path)) && selected.length > 1) {
    const paths = selected.map((i) => i.path).filter((p) => !archiveOf(p));
    if (paths.length > 1) return void api.propertiesMulti(paths).catch((e) => reportError(e, t("Properties")));
  }
  const p = path ?? selected[0]?.path ?? ctx().path;
  if (isVirtual(p) || archiveOf(p)) return;
  api.properties(p).catch((e) => reportError(e, t("Properties")));
}

/** For a shortcut: shows its target in AUREL, selected. */
export async function openLinkLocation(item: FileItem, pane: PaneId = ws().activePane) {
  try {
    const link = await api.readLink(item.path);
    const dir = link.path && parent(link.path);
    if (!dir) return ui().toast(t("This shortcut doesn't point to a file or folder."));
    if (!link.exists) return ui().toast(t("The shortcut's target “{path}” no longer exists.", { path: link.path }), "error");
    ws().navigate(pane, dir);
    const tabId = activeTabOf(pane).id;
    await useListing.getState().load(tabId, dir, { soft: true });
    useSelection.getState().setMany(tabId, [link.path]);
  } catch (e) {
    reportError(e, t("Open File Location"));
  }
}

/** Goes to the folder a file lies in and selects it. */
export async function showInFolder(path: string, pane: PaneId = ws().activePane) {
  try {
    const r = await api.resolvePath(path);
    const dir = parent(r.path);
    if (!dir) return navigate(r.path, pane);
    ws().navigate(pane, dir);
    const tabId = activeTabOf(pane).id;
    await useListing.getState().load(tabId, dir, { soft: true });
    useSelection.getState().setMany(tabId, [r.path]);
  } catch (e) {
    reportError(e, t("Can't find"));
  }
}

export function openWith(path?: string) {
  const p = path ?? ctx().selected.find((i) => !i.isDir)?.path;
  if (p) api.openWith(p).catch((e) => reportError(e, t("Open with")));
}

export function openInNewWindow(path?: string) {
  api.newWindow(path ?? ctx().path).catch((e) => reportError(e, t("New window")));
}

/* ---------------- view ---------------- */

export function setView(view: ViewMode, pane: PaneId = ws().activePane) {
  const { tab } = ctx(pane);
  ws().updateTab(pane, tab.id, { view });
}

export function setSort(key: SortKey, pane: PaneId = ws().activePane) {
  const { tab } = ctx(pane);
  const dir = tab.sort.key === key ? ((tab.sort.dir * -1) as 1 | -1) : key === "name" || key === "kind" ? 1 : -1;
  ws().updateTab(pane, tab.id, { sort: { key, dir } });
}

export function toggleHidden() {
  const s = useSettings.getState();
  s.set({ showHidden: !s.showHidden });
  ui().toast(s.showHidden ? t("Hidden items are hidden") : t("Showing hidden items"));
}

export function toggleQuickLook() {
  const { selected } = ctx();
  if (!ui().quickLook && !selected.length) return;
  ui().set({ quickLook: !ui().quickLook });
}

/* ---------------- sidebar ---------------- */

/** The pinned link of a path, wherever in the sidebar it is. */
export function pinnedLink(path: string): SidebarLink | undefined {
  const s = settings();
  return [...s.favorites, ...s.sections.flatMap((x) => x.items)].find((l) => resolveLink(l.path)?.toLowerCase() === path.toLowerCase());
}

/** Pins folders (or files, as bookmarks) to the sidebar: to a gap in one of its lists, else to the end of
 *  Favorites. What is pinned already moves there. */
export async function pinToSidebar(paths: string[], slot: LinkSlot = { list: "favorites", before: null }) {
  const entries = await api.statMany(paths).catch(() => []);
  const links = paths.flatMap((path, i) => pinnedLink(path) ?? (entries[i] ? { id: `pin:${Date.now()}${i}`, path, label: basename(path) || path, ...(entries[i].d ? {} : { file: true }) } : []));
  if (!links.length) return;
  placeLinks(links, slot);
  const s = settings();
  const title = s.sections.find((x) => x.id === slot.list)?.title ?? t("Favorites");
  if (s.collapsed[slot.list]) s.set({ collapsed: { ...s.collapsed, [slot.list]: false } });
  ui().toast(links.length === 1 ? t("Pinned “{name}” to “{section}”", { name: links[0].label ?? basename(paths[0]), section: title }) : t("Pinned {items} to “{section}”", { items: plural(links.length, "item"), section: title }), "success");
}

/** Asks for a name and adds a section to the sidebar, with these folders in it. */
export async function newSidebarSection(paths: string[] = []) {
  const title = (await promptDialog({ title: t("New Sidebar Section"), value: "", placeholder: t("Section name"), confirmLabel: t("Create") }))?.trim();
  if (!title) return;
  const id = addSection(title);
  if (paths.length) await pinToSidebar(paths, { list: id, before: null });
}

export function unpin(id: string) {
  const s = useSettings.getState();
  s.set({
    favorites: s.favorites.filter((f) => f.id !== id),
    sections: s.sections.map((sec) => ({ ...sec, items: sec.items.filter((i) => i.id !== id) })),
  });
}

/* ---------------- share, eject ---------------- */

/** Files that can go to the Windows share sheet (it takes files, not folders). */
export const canShare = (items: FileItem[]) => items.length > 0 && items.every((i) => !i.isDir && !isVirtual(i.path) && !archiveOf(i.path));

export function shareItems(items: FileItem[]) {
  const title = items.length === 1 ? items[0].name : plural(items.length, "item");
  api.share(items.map((i) => i.path), title).catch((e) => reportError(e, t("Share")));
}

/** Drives that can be taken out: USB sticks, discs, mounted disc images. */
export const canEject = (d: Drive) => (d.kind === "removable" || d.kind === "optical") && d.ready;

export async function ejectDrive(d: Drive) {
  try {
    await api.eject(d.path);
  } catch (e) {
    return reportError(e, t("Eject"));
  }
  // the letter goes away a moment later
  for (const ms of [300, 900, 2000]) window.setTimeout(() => void sys().refreshDrives(), ms);
}

/* ---------------- window ---------------- */

export const win = {
  minimize: () => getCurrentWindow().minimize(),
  toggleMaximize: () => getCurrentWindow().toggleMaximize(),
  close: () => getCurrentWindow().close(),
};

export function isFsError(e: unknown): e is FsError {
  return typeof e === "object" && e !== null && "kind" in e && "message" in e;
}
