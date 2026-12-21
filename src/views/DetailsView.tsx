import { useVirtualizer } from "@tanstack/react-virtual";
import { TagDots } from "../components/TagDots";
import { ChevronDown, ChevronUp } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { setSort } from "../actions";
import { FileIcon } from "../components/FileIcon";
import { useBottomSpace } from "../components/liquid/Glass";
import { ATTR } from "../ipc/types";
import { kindLabel } from "../lib/filetypes";
import { formatDate, formatSize } from "../lib/format";
import type { FileItem } from "../state/listing";
import { useTabSelection } from "../state/selection";
import { useSettings, type ColumnConfig, type ColumnId } from "../state/settings";
import { useUi } from "../state/ui";
import { displayName } from "../state/view";
import type { PaneId, Tab } from "../state/workspace";
import { useIsCut, useItemHandlers } from "./interactions";
import { RenameField } from "./RenameField";
import { useMarquee } from "./marquee";

import { t } from "../i18n";
const HEADER_H = 28;

const titles: Record<ColumnId, string> = {
  name: t("Name"),
  modified: t("Date Modified"),
  kind: t("Kind"),
  size: t("Size"),
  created: t("Date Created"),
  attrs: t("Attributes"),
  location: t("Location"),
};

function attrString(a: number) {
  return [
    a & ATTR.READONLY ? "R" : "",
    a & ATTR.HIDDEN ? "H" : "",
    a & 0x4 ? "S" : "",
    a & ATTR.ARCHIVE ? "A" : "",
    a & ATTR.COMPRESSED ? "C" : "",
    a & ATTR.ENCRYPTED ? "E" : "",
  ].join("");
}

function cell(col: ColumnId, item: FileItem) {
  switch (col) {
    case "modified":
      return formatDate(item.modified);
    case "created":
      return formatDate(item.created);
    case "kind":
      return kindLabel(item.ext, item.isDir, item.link);
    case "size":
      // folders show their total size when it is known (Everything or a calculation)
      return item.isDir && !item.sizeKnown ? "—" : formatSize(item.size);
    case "attrs":
      return attrString(item.attrs);
    case "location":
      // <bdi> keeps the path in reading order inside the right-to-left (left-truncating) cell
      return <bdi>{item.location ?? ""}</bdi>;
    default:
      return "";
  }
}

interface RowProps {
  item: FileItem;
  columns: ColumnConfig[];
  selected: boolean;
  focused: boolean;
  renaming: boolean;
  tabId: string;
  top: number;
  height: number;
  index: number;
  showExtensions: boolean;
  h: ReturnType<typeof useItemHandlers>;
  iconSize: number;
  width: number;
}

const Row = memo(function Row({ item, columns, selected, focused, renaming, tabId, top, height, index, showExtensions, h, iconSize, width }: RowProps) {
  const cut = useIsCut(item.path);
  return (
    <div
      className={`row${selected ? " selected" : ""}${focused ? " focused" : ""}${index % 2 ? " odd" : ""}${cut || item.hidden ? " dim" : ""}`}
      style={{ transform: `translateY(${top}px)`, height, width }}
      onMouseDown={(e) => h.onItemMouseDown(e, item)}
      onClick={(e) => h.onItemClick(e, item)}
      onDoubleClick={(e) => h.onItemDoubleClick(e, item)}
      onAuxClick={(e) => h.onItemAuxClick(e, item)}
      onContextMenu={(e) => h.onItemContextMenu(e, item)}
      draggable={!renaming}
      onDragStart={(e) => h.onItemDragStart(e, item)}
      {...h.folderDropProps(item)}
      data-path={item.path}
      data-drop-path={item.isDir ? item.path : undefined}
      role="row"
      aria-selected={selected}
    >
      {columns.map((c) =>
        c.id === "name" ? (
          <div key="name" className="cell name" style={{ width: c.width }}>
            <FileIcon item={item} size={iconSize} />
            {renaming ? <RenameField tabId={tabId} item={item} /> : <span className="truncate">{displayName(item, showExtensions)}</span>}
            {!renaming && <TagDots path={item.path} />}
          </div>
        ) : (
          <div key={c.id} className={`cell ${c.id} truncate`} style={{ width: c.width }} title={c.id === "location" ? item.location : undefined}>
            {cell(c.id, item)}
          </div>
        ),
      )}
    </div>
  );
});

interface Props {
  pane: PaneId;
  tab: Tab;
  dir: string;
  items: FileItem[];
  compact?: boolean;
  active: boolean;
  /** search results: adds a Location column */
  searching?: boolean;
}

export function DetailsView({ pane, tab, dir, items, compact, active, searching }: Props) {
  const allColumns = useSettings((s) => s.columns);
  const setSettings = useSettings((s) => s.set);
  const showExtensions = useSettings((s) => s.showExtensions);
  const [locationWidth, setLocationWidth] = useState(320);
  // the same array while nothing changes: the rows are memoised on it
  const columns = useMemo<ColumnConfig[]>(() => {
    const shown = allColumns.filter((c) => c.visible && (!compact || ["name", "modified", "size", "kind"].includes(c.id)));
    return searching ? [shown[0], { id: "location", width: locationWidth, visible: true }, ...shown.slice(1)] : shown;
  }, [allColumns, compact, searching, locationWidth]);
  const sel = useTabSelection(tab.id);
  const renaming = useUi((s) => (s.renaming?.tab === tab.id ? s.renaming.path : null));
  const openMenu = useUi((s) => s.openMenu);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowH = compact ? 24 : 30;
  const h = useItemHandlers(pane, tab.id, dir);

  const virt = useVirtualizer({ count: items.length, getScrollElement: () => scrollRef.current, estimateSize: () => rowH, overscan: 12, scrollMargin: HEADER_H, scrollPaddingStart: HEADER_H, scrollPaddingEnd: useBottomSpace() });

  // keep the keyboard focus visible, also when its item arrives after it was chosen (going up, a new file)
  const focusAt = useMemo(() => (sel.focus ? items.findIndex((it) => it.path === sel.focus) : -1), [items, sel.focus]);
  useEffect(() => {
    if (focusAt >= 0) virt.scrollToIndex(focusAt, { align: "auto" });
  }, [sel.focus, focusAt >= 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const columnsWidth = columns.reduce((a, c) => a + c.width, 0);
  const totalWidth = columnsWidth + 24;
  // rows end where the columns end, like Explorer: the empty area to their right is background,
  // so a drag there starts a rubber band instead of grabbing a row
  const rowWidth = columnsWidth + 12;
  const ROW_LEFT = 6;

  const marquee = useMarquee(
    scrollRef,
    tab.id,
    (r) => {
      const out: string[] = [];
      if (r.x > ROW_LEFT + rowWidth || r.x + r.w < ROW_LEFT) return out;
      const a = Math.max(0, Math.floor(r.y / rowH));
      const b = Math.min(items.length - 1, Math.floor((r.y + r.h) / rowH));
      for (let i = a; i <= b; i++) out.push(items[i].path);
      return out;
    },
    HEADER_H,
  );

  const startResize = (e: React.MouseEvent, id: ColumnId) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const start = id === "location" ? locationWidth : allColumns.find((c) => c.id === id)!.width;
    const move = (ev: MouseEvent) => {
      const w = Math.max(id === "name" ? 140 : 56, start + ev.clientX - startX);
      if (id === "location") return setLocationWidth(w);
      setSettings({ columns: useSettings.getState().columns.map((c) => (c.id === id ? { ...c, width: w } : c)) });
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing-col");
    };
    document.body.classList.add("resizing-col");
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const headerMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    openMenu({
      x: e.clientX,
      y: e.clientY,
      items: allColumns
        .filter((c) => c.id !== "name")
        .map((c) => ({
          id: c.id,
          label: titles[c.id],
          checked: c.visible,
          run: () => setSettings({ columns: useSettings.getState().columns.map((x) => (x.id === c.id ? { ...x, visible: !x.visible } : x)) }),
        })),
    });
  };

  return (
    <div className={`details${compact ? " compact" : ""}${active ? " active" : ""}`}>
      <div
        ref={scrollRef}
        className="details-scroll"
        onMouseDown={(e) => {
          h.onBackgroundMouseDown(e);
          marquee.onMouseDown(e);
        }}
        onContextMenu={h.onBackgroundContextMenu}
        {...h.backgroundDropProps}
        tabIndex={-1}
      >
        <div className="details-header" style={{ minWidth: totalWidth }} onContextMenu={headerMenu} role="row">
          {columns.map((c) => {
            const sortKey = c.id === "attrs" || c.id === "location" ? null : c.id;
            const sorted = sortKey && tab.sort.key === sortKey;
            return (
              <div
                key={c.id}
                className={`hcell ${c.id}${sorted ? " sorted" : ""}`}
                style={{ width: c.width }}
                onClick={() => sortKey && setSort(sortKey, pane)}
                role="columnheader"
              >
                <span className="truncate">{titles[c.id]}</span>
                {sorted && (tab.sort.dir === 1 ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
                <span className="col-resize" onMouseDown={(e) => startResize(e, c.id)} onClick={(e) => e.stopPropagation()} />
              </div>
            );
          })}
        </div>
        <div
          className="details-body"
          style={{ height: Math.max(virt.getTotalSize(), 0), minWidth: totalWidth }}
          onMouseDown={(e) => {
            h.onBackgroundMouseDown(e);
            marquee.onMouseDown(e);
          }}
        >
          {virt.getVirtualItems().map((v) => {
            const item = items[v.index];
            return (
              <Row
                key={item.path}
                item={item}
                index={v.index}
                columns={columns}
                selected={sel.selected.has(item.path)}
                focused={sel.focus === item.path}
                renaming={renaming === item.path}
                tabId={tab.id}
                top={v.start - HEADER_H}
                height={rowH}
                showExtensions={showExtensions}
                h={h}
                iconSize={compact ? 16 : 18}
                width={rowWidth}
              />
            );
          })}
          {marquee.rect && <div className="marquee" style={{ left: marquee.rect.x, top: marquee.rect.y, width: marquee.rect.w, height: marquee.rect.h }} />}
        </div>
      </div>
    </div>
  );
}
