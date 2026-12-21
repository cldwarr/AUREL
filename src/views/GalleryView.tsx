import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef } from "react";
import { FileIcon } from "../components/FileIcon";
import { Preview } from "../components/Preview";
import { kindLabel } from "../lib/filetypes";
import { formatDate, formatSize } from "../lib/format";
import type { FileItem } from "../state/listing";
import { useSelection, useTabSelection } from "../state/selection";
import type { PaneId, Tab } from "../state/workspace";
import { gridColumns, useItemHandlers } from "./interactions";

import { t } from "../i18n";
const THUMB = 72;

export function GalleryView({ pane, tab, dir, items, active }: { pane: PaneId; tab: Tab; dir: string; items: FileItem[]; active: boolean }) {
  const sel = useTabSelection(tab.id);
  const h = useItemHandlers(pane, tab.id, dir);
  const stripRef = useRef<HTMLDivElement>(null);
  gridColumns.set(tab.id, 1);

  const focus = items.find((i) => i.path === sel.focus) ?? items.find((i) => sel.selected.has(i.path));

  // Gallery always shows something: select the first item when nothing is selected.
  useEffect(() => {
    if (!focus && items.length) useSelection.getState().setMany(tab.id, [items[0].path]);
  }, [items.length, focus, tab.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const virt = useVirtualizer({
    horizontal: true,
    count: items.length,
    getScrollElement: () => stripRef.current,
    estimateSize: () => THUMB + 12,
    overscan: 8,
  });

  useEffect(() => {
    const i = items.findIndex((it) => it.path === focus?.path);
    if (i >= 0) virt.scrollToIndex(i, { align: "center", behavior: "smooth" });
  }, [focus?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`gallery${active ? " active" : ""}`} onContextMenu={h.onBackgroundContextMenu} {...h.backgroundDropProps}>
      <div className="gallery-stage" onDoubleClick={(e) => focus && h.onItemDoubleClick(e, focus)}>
        {focus ? (
          <>
            <div className="gallery-preview" key={focus.path}>
              <Preview item={focus} large />
            </div>
            <div className="gallery-caption">
              <div className="gallery-name truncate">{focus.name}</div>
              <div className="muted tnum">
                {kindLabel(focus.ext, focus.isDir, focus.link)}
                {!focus.isDir && ` · ${formatSize(focus.size)}`} · {formatDate(focus.modified)}
              </div>
            </div>
          </>
        ) : (
          <div className="muted">{t("Empty folder")}</div>
        )}
      </div>
      <div
        className="gallery-strip"
        ref={stripRef}
        onWheel={(e) => {
          if (stripRef.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) stripRef.current.scrollLeft += e.deltaY;
        }}
      >
        <div style={{ width: virt.getTotalSize(), height: "100%", position: "relative" }}>
          {virt.getVirtualItems().map((v) => {
            const it = items[v.index];
            const selected = sel.selected.has(it.path);
            return (
              <div
                key={it.path}
                data-path={it.path}
                data-drop-path={it.isDir ? it.path : undefined}
                className={`gthumb${selected ? " selected" : ""}`}
                style={{ transform: `translateX(${v.start}px)`, width: THUMB + 4 }}
                onMouseDown={(e) => h.onItemMouseDown(e, it)}
                onClick={(e) => h.onItemClick(e, it)}
                onDoubleClick={(e) => h.onItemDoubleClick(e, it)}
                onContextMenu={(e) => h.onItemContextMenu(e, it)}
                draggable
                onDragStart={(e) => h.onItemDragStart(e, it)}
                {...h.folderDropProps(it)}
                title={it.name}
              >
                <FileIcon item={it} size={THUMB - 8} thumbnail />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
