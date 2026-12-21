import { useVirtualizer } from "@tanstack/react-virtual";
import { TagDots } from "../components/TagDots";
import { memo, useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { FileIcon } from "../components/FileIcon";
import { useBottomSpace } from "../components/liquid/Glass";
import type { FileItem } from "../state/listing";
import { useTabSelection } from "../state/selection";
import { useSettings } from "../state/settings";
import { useUi } from "../state/ui";
import { displayName } from "../state/view";
import type { PaneId, Tab } from "../state/workspace";
import { gridColumns, useIsCut, useItemHandlers } from "./interactions";
import { useMarquee } from "./marquee";
import { RenameField } from "./RenameField";

const PAD = 12;

const Cell = memo(function Cell({
  item,
  selected,
  focused,
  renaming,
  tabId,
  size,
  width,
  showExtensions,
  h,
}: {
  item: FileItem;
  selected: boolean;
  focused: boolean;
  renaming: boolean;
  tabId: string;
  size: number;
  width: number;
  showExtensions: boolean;
  h: ReturnType<typeof useItemHandlers>;
}) {
  const cut = useIsCut(item.path);
  return (
    <div
      data-path={item.path}
      data-drop-path={item.isDir ? item.path : undefined}
      className={`icell${selected ? " selected" : ""}${focused ? " focused" : ""}${cut || item.hidden ? " dim" : ""}`}
      style={{ width }}
      onMouseDown={(e) => h.onItemMouseDown(e, item)}
      onClick={(e) => h.onItemClick(e, item)}
      onDoubleClick={(e) => h.onItemDoubleClick(e, item)}
      onAuxClick={(e) => h.onItemAuxClick(e, item)}
      onContextMenu={(e) => h.onItemContextMenu(e, item)}
      draggable={!renaming}
      onDragStart={(e) => h.onItemDragStart(e, item)}
      {...h.folderDropProps(item)}
      title={item.name}
    >
      <div className="icell-art" style={{ height: size, width: size }}>
        <FileIcon item={item} size={size} thumbnail />
      </div>
      {renaming ? (
        <RenameField tabId={tabId} item={item} multiline />
      ) : (
        <div className="icell-label">
          <span>{displayName(item, showExtensions)}</span>
          <TagDots path={item.path} />
        </div>
      )}
    </div>
  );
});

export function IconView({ pane, tab, dir, items, active }: { pane: PaneId; tab: Tab; dir: string; items: FileItem[]; active: boolean }) {
  const size = useSettings((s) => s.iconSize);
  const showExtensions = useSettings((s) => s.showExtensions);
  const sel = useTabSelection(tab.id);
  const renaming = useUi((s) => (s.renaming?.tab === tab.id ? s.renaming.path : null));
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const h = useItemHandlers(pane, tab.id, dir);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const cellW = Math.max(92, size + 36);
  const cols = Math.max(1, Math.floor((width - PAD * 2) / cellW));
  const colW = Math.floor((width - PAD * 2) / cols);
  const rowH = size + 52;
  const rows = Math.ceil(items.length / cols);
  gridColumns.set(tab.id, cols);

  const virt = useVirtualizer({ count: rows, getScrollElement: () => scrollRef.current, estimateSize: () => rowH, overscan: 4, scrollPaddingEnd: useBottomSpace() });
  useEffect(() => virt.measure(), [rowH]); // eslint-disable-line react-hooks/exhaustive-deps

  const focusAt = useMemo(() => (sel.focus ? items.findIndex((it) => it.path === sel.focus) : -1), [items, sel.focus]);
  useEffect(() => {
    if (focusAt >= 0) virt.scrollToIndex(Math.floor(focusAt / cols), { align: "auto" });
  }, [sel.focus, focusAt >= 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const marquee = useMarquee(scrollRef, tab.id, (r) => {
    const out: string[] = [];
    const r0 = Math.max(0, Math.floor((r.y - PAD) / rowH));
    const r1 = Math.min(rows - 1, Math.floor((r.y + r.h - PAD) / rowH));
    for (let row = r0; row <= r1; row++) {
      for (let c = 0; c < cols; c++) {
        const x = PAD + c * colW + (colW - (size + 24)) / 2;
        const y = PAD + row * rowH;
        const w = size + 24;
        if (x < r.x + r.w && x + w > r.x && y < r.y + r.h && y + rowH - 8 > r.y) {
          const it = items[row * cols + c];
          if (it) out.push(it.path);
        }
      }
    }
    return out;
  });

  return (
    <div
      ref={scrollRef}
      className={`icons${active ? " active" : ""}`}
      onMouseDown={(e) => {
        h.onBackgroundMouseDown(e);
        marquee.onMouseDown(e);
      }}
      onContextMenu={h.onBackgroundContextMenu}
      {...h.backgroundDropProps}
      tabIndex={-1}
    >
      <div className="icons-body" style={{ height: virt.getTotalSize() + PAD * 2 }} onMouseDown={(e) => { h.onBackgroundMouseDown(e); marquee.onMouseDown(e); }}>
        {virt.getVirtualItems().map((v) => (
          <div key={v.index} className="icons-row" style={{ transform: `translateY(${v.start + PAD}px)`, height: rowH, left: PAD, right: PAD }}>
            {items.slice(v.index * cols, v.index * cols + cols).map((item) => (
              <Cell
                key={item.path}
                item={item}
                selected={sel.selected.has(item.path)}
                focused={sel.focus === item.path}
                renaming={renaming === item.path}
                tabId={tab.id}
                size={size}
                width={colW}
                showExtensions={showExtensions}
                h={h}
              />
            ))}
          </div>
        ))}
        {marquee.rect && <div className="marquee" style={{ left: marquee.rect.x, top: marquee.rect.y, width: marquee.rect.w, height: marquee.rect.h }} />}
      </div>
    </div>
  );
}
