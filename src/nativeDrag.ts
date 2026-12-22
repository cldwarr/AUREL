/**
 * File drag & drop through the operating system.
 *
 * Dragging files starts a real OLE drag (`start_drag` → SHDoDragDrop) so they can be dropped into
 * Explorer, the desktop, mail, chats, browsers … Drops into AUREL — from AUREL itself or from other
 * apps — arrive as Tauri drag-drop events with a position; the element under the cursor decides
 * the destination: anything with `data-drop-path` (folders in views, sidebar rows, breadcrumbs,
 * tabs, the column view's folder), otherwise the folder shown in the pane.
 */
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useState } from "react";
import { dropOp, pinToSidebar, transfer } from "./actions";
import { plural, t } from "./i18n";
import { api } from "./ipc/api";
import { archiveOf, basename, inArchive, isVirtual, parent, samePath, VIRTUAL } from "./lib/path";
import { linkSlotAt, markLink, type LinkSlot } from "./sidebarDrag";
import { refreshPath, type FileItem } from "./state/listing";
import { tagName, tagsOf, toggleTag } from "./lib/tags";
import { labelForPath } from "./state/system";
import { reportError } from "./state/ui";
import { activeTabOf, currentPath, ws, type PaneId } from "./state/workspace";

let source: { paths: string[] } | null = null;
let sourceTimer: number | undefined;

/** Starts dragging `items` out of the view. Resolves after the drop (or cancel). */
export async function startNativeDrag(items: FileItem[]) {
  const paths = items.map((i) => i.path);
  window.clearTimeout(sourceTimer);
  source = { paths };
  document.documentElement.classList.add("native-dragging");
  try {
    const outcome = await api.startDrag(paths);
    // another app may have moved the files away
    if (outcome === "move") for (const dir of new Set(paths.map((p) => parent(p) ?? ""))) if (dir) refreshPath(dir);
  } catch (e) {
    reportError(e, t("Drag"));
  } finally {
    document.documentElement.classList.remove("native-dragging");
    // the drop event for our own window can arrive just after the drag loop returns
    sourceTimer = window.setTimeout(() => (source = null), 1500);
  }
}

export interface DropTarget {
  path: string;
  pane: PaneId;
  el: HTMLElement | null;
  /** a gap between the pinned folders of the sidebar: pinned there, nothing moves on the disk */
  pin?: LinkSlot;
}

/** The destination under a point (CSS pixels), or null when nothing there accepts files. */
export function dropTargetAt(x: number, y: number, dragged: string[] = source?.paths ?? []): DropTarget | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el) return null;
  const pin = el.closest("[data-links]") && !dragged.some((d) => inArchive(d) || isVirtual(d)) ? linkSlotAt(x, y, true) : null;
  if (pin) return { path: "", pane: ws().activePane, el: null, pin };
  const paneEl = el.closest("[data-pane]") as HTMLElement | null;
  const pane: PaneId = paneEl?.dataset.pane === "right" ? "right" : paneEl?.dataset.pane === "left" ? "left" : ws().activePane;
  const explicit = el.closest("[data-drop-path]") as HTMLElement | null;
  const fromZip = dragged.some((d) => archiveOf(d));
  const accepts = (p: string) =>
    (!isVirtual(p) || (p === VIRTUAL.recycle && !fromZip) || (p.startsWith("::tag:") && !fromZip)) && !inArchive(p) && !dragged.some((d) => samePath(d, p));
  if (explicit?.dataset.dropPath && accepts(explicit.dataset.dropPath)) return { path: explicit.dataset.dropPath, pane, el: explicit };
  if (!paneEl) return null;
  const p = currentPath(activeTabOf(pane));
  if (isVirtual(p) || !accepts(p)) return null;
  return { path: p, pane, el: paneEl.querySelector(".pane-content") };
}

async function drop(paths: string[], target: DropTarget) {
  if (target.pin) return pinToSidebar(paths, target.pin);
  if (target.path.startsWith("::tag:")) {
    const tag = target.path.slice(6);
    return void toggleTag(paths.filter((p) => !tagsOf(p).includes(tag)), tag);
  }
  if (target.path === VIRTUAL.recycle) {
    // never recycle files that came from another app's virtual location by accident: paths are real here
    return api.recycle(paths).then(
      () => paths.forEach((p) => refreshPath(parent(p) ?? "")),
      (e) => reportError(e, t("Delete")),
    );
  }
  const keys = await api.keyState().catch(() => ({ ctrl: false, shift: false, alt: false }));
  await transfer(dropOp(paths, target.path, { ctrlKey: keys.ctrl, shiftKey: keys.shift }), paths, target.path, target.pane);
}

/** Listens for drag-drop events over the window; returns the hint shown near the cursor. */
export function useFileDrop() {
  const [hint, setHint] = useState<{ x: number; y: number; text: string } | null>(null);
  useEffect(() => {
    let highlighted: HTMLElement | null = null;
    let count = 0;
    const highlight = (el: HTMLElement | null) => {
      if (el === highlighted) return;
      highlighted?.classList.remove("drop-target");
      highlighted = el;
      el?.classList.add("drop-target");
    };
    const un = getCurrentWebview().onDragDropEvent((event) => {
      const p = event.payload;
      if (p.type === "leave") {
        highlight(null);
        markLink(null);
        setHint(null);
        return;
      }
      if (p.type === "enter") count = p.paths.length;
      const dpr = window.devicePixelRatio;
      const x = p.position.x / dpr;
      const y = p.position.y / dpr;
      const paths = p.type === "drop" || p.type === "enter" ? p.paths : (source?.paths ?? []);
      const target = dropTargetAt(x, y, paths.length ? paths : (source?.paths ?? []));
      if (p.type === "drop") {
        highlight(null);
        markLink(null);
        setHint(null);
        // items dragged out of a ZIP arrive without file paths (the shell offers them as virtual files)
        const dropped = p.paths.length ? p.paths : (source?.paths.filter((s) => archiveOf(s)) ?? []);
        if (target && dropped.length) void drop(dropped, target);
        return;
      }
      highlight(target?.el ?? null);
      markLink(target?.pin ?? null);
      const name = target ? (labelForPath(target.path) ?? (basename(target.path) || target.path)) : "";
      const n = count || source?.paths.length || 0;
      setHint(
        target
          ? {
              x,
              y,
              text: target.pin
                ? t("Pin {items} to the sidebar", { items: plural(n, "item") })
                : target.path.startsWith("::tag:")
                  ? t("Tag {items}: {name}", { items: plural(n, "item"), name: tagName(target.path.slice(6)) })
                  : target.path === VIRTUAL.recycle
                  ? t("Move {items} to the Recycle Bin", { items: plural(n, "item") })
                  : t("{items} → “{folder}”", { items: plural(n, "item"), folder: name }),
            }
          : null,
      );
    });
    return () => {
      void un.then((f) => f());
      highlight(null);
    };
  }, []);
  return hint;
}
