import { useCallback, useMemo } from "react";
import { startNativeDrag } from "../nativeDrag";
import { ctx, dropOp, openItem, transfer, useClip } from "../actions";
import { DRAG_MIME, readDrag } from "../components/dnd";
import { isVirtual } from "../lib/path";
import { backgroundMenu, itemMenu, nativeMenu } from "../menus";
import type { FileItem } from "../state/listing";
import { useSelection } from "../state/selection";
import { useUi } from "../state/ui";
import { visibleOf } from "../state/view";
import { useWorkspace, type PaneId } from "../state/workspace";

/** Shared mouse / drag behaviour for every file view. */
export function useItemHandlers(pane: PaneId, tabId: string, dir: string) {
  const select = useSelection((s) => s.select);

  const activate = useCallback(() => useWorkspace.getState().setActivePane(pane), [pane]);

  const onItemMouseDown = useCallback(
    (e: React.MouseEvent, item: FileItem) => {
      activate();
      if (e.button === 2) {
        // right-click on an unselected item selects it alone (Explorer/Finder)
        if (!useSelection.getState().get(tabId).selected.has(item.path)) select(tabId, item.path, "replace");
        return;
      }
      if (e.button !== 0) return;
      const sel = useSelection.getState().get(tabId);
      if (e.shiftKey) select(tabId, item.path, "range", visibleOf(tabId).map((i) => i.path));
      else if (e.ctrlKey || e.metaKey) select(tabId, item.path, "toggle");
      else if (!sel.selected.has(item.path)) select(tabId, item.path, "replace");
      else useSelection.getState().set(tabId, { ...sel, focus: item.path, anchor: item.path });
    },
    [tabId, select, activate],
  );

  /** Click (mouse up) on an already-selected item collapses a multi-selection to it. */
  const onItemClick = useCallback(
    (e: React.MouseEvent, item: FileItem) => {
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.button !== 0) return;
      const sel = useSelection.getState().get(tabId);
      if (sel.selected.size > 1 && sel.selected.has(item.path)) select(tabId, item.path, "replace");
    },
    [tabId, select],
  );

  const onItemDoubleClick = useCallback(
    (e: React.MouseEvent, item: FileItem) => {
      if (e.button !== 0) return;
      openItem(item, { pane, newTab: e.ctrlKey });
    },
    [pane],
  );

  const onItemAuxClick = useCallback(
    (e: React.MouseEvent, item: FileItem) => {
      if (e.button === 1 && item.isDir) useWorkspace.getState().newTab(pane, item.path, { background: true });
    },
    [pane],
  );

  const onItemContextMenu = useCallback(
    (e: React.MouseEvent, item: FileItem) => {
      e.preventDefault();
      e.stopPropagation();
      activate();
      const { selected } = ctx(pane);
      const selection = selected.length ? selected : [item];
      if (e.shiftKey) return void nativeMenu(pane, selection, e.clientX, e.clientY, true);
      useUi.getState().openMenu({ x: e.clientX, y: e.clientY, items: itemMenu(pane, item, selection, e.clientX, e.clientY) });
    },
    [pane, activate],
  );

  const onBackgroundContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      activate();
      useSelection.getState().clear(tabId);
      if (e.shiftKey) return void nativeMenu(pane, [], e.clientX, e.clientY, true);
      useUi.getState().openMenu({ x: e.clientX, y: e.clientY, items: backgroundMenu(pane, e.clientX, e.clientY) });
    },
    [pane, tabId, activate],
  );

  const onBackgroundMouseDown = useCallback(
    (e: React.MouseEvent) => {
      activate();
      if (e.target === e.currentTarget && e.button === 0 && !e.ctrlKey && !e.shiftKey) useSelection.getState().clear(tabId);
    },
    [tabId, activate],
  );

  const onItemDragStart = useCallback(
    (e: React.DragEvent, item: FileItem) => {
      const { selected } = ctx(pane);
      const list = useSelection.getState().get(tabId).selected.has(item.path) && selected.length ? selected : [item];
      // a real OLE drag, so files can also go to Explorer, the desktop and other apps
      e.preventDefault();
      void startNativeDrag(list);
    },
    [pane, tabId, dir],
  );

  /** Drop target handling for folders inside the view. */
  const folderDropProps = useCallback((item: FileItem) =>
    item.isDir
      ? {
          onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = e.ctrlKey ? "copy" : "move";
            (e.currentTarget as HTMLElement).classList.add("drop-target");
          },
          onDragLeave: (e: React.DragEvent) => (e.currentTarget as HTMLElement).classList.remove("drop-target"),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            e.stopPropagation();
            (e.currentTarget as HTMLElement).classList.remove("drop-target");
            const d = readDrag(e.dataTransfer);
            if (!d || d.paths.includes(item.path)) return;
            void transfer(dropOp(d.paths, item.path, e), d.paths, item.path, pane);
          },
        }
      : {}, [pane]);

  const backgroundDropProps = useMemo(() => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_MIME) || isVirtual(dir)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = e.ctrlKey ? "copy" : "move";
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      const d = readDrag(e.dataTransfer);
      if (!d || isVirtual(dir) || d.sourceDir.toLowerCase() === dir.toLowerCase()) return;
      void transfer(dropOp(d.paths, dir, e), d.paths, dir, pane);
    },
  }), [pane, dir]);

  // one object for the life of the folder: rows and cells are memoised on it, so scrolling
  // only renders the rows that come into view
  return useMemo(() => ({
    onItemMouseDown,
    onItemClick,
    onItemDoubleClick,
    onItemAuxClick,
    onItemContextMenu,
    onBackgroundContextMenu,
    onBackgroundMouseDown,
    onItemDragStart,
    folderDropProps,
    backgroundDropProps,
  }), [onItemMouseDown, onItemClick, onItemDoubleClick, onItemAuxClick, onItemContextMenu, onBackgroundContextMenu, onBackgroundMouseDown, onItemDragStart, folderDropProps, backgroundDropProps]);
}

export function useIsCut(path: string) {
  return useClip((s) => s.cut && s.paths.has(path));
}

/** Columns per row of grid views, so arrow-key navigation can move vertically. */
export const gridColumns = new Map<string, number>();
