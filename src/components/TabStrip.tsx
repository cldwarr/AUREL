import { Plus, X } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import { dropOp, transfer } from "../actions";
import { basename, isVirtual, virtualLabel } from "../lib/path";
import { labelForPath } from "../state/system";
import { useUi } from "../state/ui";
import { currentPath, useWorkspace, type PaneId, type Tab } from "../state/workspace";
import { DRAG_MIME, readDrag } from "./dnd";
import { FolderIcon } from "./FileIcon";

import { t as tr } from "../i18n";
const TAB_MIME = "application/x-aurel-tab";

export function tabTitle(t: Tab) {
  const p = currentPath(t);
  if (!p) return tr("New Tab");
  if (isVirtual(p)) return virtualLabel(p);
  return labelForPath(p) ?? basename(p);
}

export function TabStrip({ pane }: { pane: PaneId }) {
  const tabs = useWorkspace((s) => s.panes[pane].tabs);
  const active = useWorkspace((s) => s.panes[pane].active);
  const w = useWorkspace.getState;
  const openMenu = useUi((s) => s.openMenu);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const hoverTimer = useRef<number>(undefined);

  const onTabDragOver = (e: DragEvent, i: number, t: Tab) => {
    if (e.dataTransfer.types.includes(TAB_MIME)) {
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      setDropIndex(e.clientX < r.left + r.width / 2 ? i : i + 1);
    } else if (e.dataTransfer.types.includes(DRAG_MIME)) {
      // dragging files over a tab: activate it after a short hover (spring-loading)
      e.preventDefault();
      if (t.id !== active && !hoverTimer.current) {
        hoverTimer.current = window.setTimeout(() => {
          w().activateTab(pane, t.id);
          hoverTimer.current = undefined;
        }, 550);
      }
    }
  };

  const onTabDrop = (e: DragEvent, t: Tab) => {
    e.preventDefault();
    clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
    const tabData = e.dataTransfer.getData(TAB_MIME);
    if (tabData) {
      const { pane: from, id } = JSON.parse(tabData) as { pane: PaneId; id: string };
      const to = dropIndex ?? tabs.length;
      setDropIndex(null);
      if (from === pane) w().moveTab(pane, id, to);
      else w().moveTabToPane(from, id, pane, to);
      return;
    }
    const files = readDrag(e.dataTransfer);
    const dest = currentPath(t);
    if (files && dest && !isVirtual(dest)) void transfer(dropOp(files.paths, dest, e), files.paths, dest, pane);
  };

  const menu = (e: React.MouseEvent, t: Tab) => {
    e.preventDefault();
    openMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { id: "new", label: tr("New Tab"), shortcut: "Ctrl+T", run: () => w().newTab(pane, currentPath(t)) },
        { id: "dup", label: tr("Duplicate Tab"), run: () => w().duplicateTab(pane, t.id) },
        { id: "move", label: pane === "left" ? tr("Move to Right Pane") : tr("Move to Left Pane"), run: () => w().moveTabToPane(pane, t.id, pane === "left" ? "right" : "left") },
        { id: "s", label: "", separator: true },
        { id: "close", label: tr("Close Tab"), shortcut: "Ctrl+W", run: () => w().closeTab(pane, t.id) },
        {
          id: "others",
          label: tr("Close Other Tabs"),
          disabled: tabs.length < 2,
          run: () => tabs.filter((x) => x.id !== t.id).forEach((x) => w().closeTab(pane, x.id)),
        },
        { id: "reopen", label: tr("Reopen Closed Tab"), shortcut: "Ctrl+Shift+T", disabled: w().closed.length === 0, run: () => w().reopenClosed() },
      ],
    });
  };

  return (
    <div
      className="tabstrip"
      data-tauri-drag-region
      onDoubleClick={(e) => e.target === e.currentTarget && w().newTab(pane, currentPath(tabs.find((t) => t.id === active)!))}
      onDragLeave={() => setDropIndex(null)}
    >
      {tabs.map((t, i) => (
        <div
          key={t.id}
          data-drop-path={isVirtual(currentPath(t)) ? undefined : currentPath(t)}
          className={`tab${t.id === active ? " active" : ""}${dropIndex === i ? " drop-before" : ""}${dropIndex === i + 1 && i === tabs.length - 1 ? " drop-after" : ""}`}
          onMouseDown={(e) => e.button === 0 && w().activateTab(pane, t.id)}
          onAuxClick={(e) => e.button === 1 && w().closeTab(pane, t.id)}
          onContextMenu={(e) => menu(e, t)}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(TAB_MIME, JSON.stringify({ pane, id: t.id }));
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragOver={(e) => onTabDragOver(e, i, t)}
          onDragLeave={() => {
            clearTimeout(hoverTimer.current);
            hoverTimer.current = undefined;
          }}
          onDrop={(e) => onTabDrop(e, t)}
          title={currentPath(t)}
        >
          <FolderIcon size={14} />
          <span className="tab-title truncate">{tabTitle(t)}</span>
          {tabs.length > 1 && (
            <button
              className="tab-close"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => w().closeTab(pane, t.id)}
              aria-label={tr("Close tab")}
            >
              <X size={12} strokeWidth={2.2} />
            </button>
          )}
        </div>
      ))}
      <button className="tab-new" onClick={() => w().newTab(pane, currentPath(tabs.find((t) => t.id === active)!))} title={tr("New tab (Ctrl+T)")}>
        <Plus size={15} />
      </button>
      <div className="tabstrip-fill" data-tauri-drag-region />
    </div>
  );
}
