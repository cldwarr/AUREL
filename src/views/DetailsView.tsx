import { useVirtualizer } from "@tanstack/react-virtual";
import { TagDots } from "../components/TagDots";
import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { setSort } from "../actions";
import { FileIcon } from "../components/FileIcon";
import { ATTR } from "../ipc/types";
import { kindLabel } from "../lib/filetypes";
import { formatDate, formatSize } from "../lib/format";
import type { FileItem } from "../state/listing";
import { useTabSelection } from "../state/selection";
import { useSettings, type ColumnConfig, type ColumnId } from "../state/settings";
import { useUi } from "../state/ui";
import { closeBranch, openBranch, useTree } from "../state/tree";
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
  /** The rows above and below are chosen too: they make one block. */
  joinsUp: boolean;
  joinsDown: boolean;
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
  /** The triangle of a folder: open, closed, or null where folders do not open in place. */
  open: boolean | null;
  onToggle: (item: FileItem, open: boolean) => void;
}

/** How far the items of a folder opened in place stand in from it. */
const STEP = 18;

const Row = memo(function Row({ item, columns, selected, joinsUp, joinsDown, focused, renaming, tabId, top, height, index, showExtensions, h, iconSize, width, open, onToggle }: RowProps) {
  const cut = useIsCut(item.path);
  return (
    <div
      className={`row${selected ? " selected" : ""}${joinsUp ? " joins-up" : ""}${joinsDown ? " joins-down" : ""}${focused ? " focused" : ""}${index % 2 ? " odd" : ""}${cut || item.hidden ? " dim" : ""}`}
      style={{ transform: `translateY(${top}px)`, height, "--line-from": `${(open !== null ? 28 : 14) + (item.depth ?? 0) * STEP}px` } as React.CSSProperties}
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
      aria-expanded={open !== null && item.isDir ? open : undefined}
      aria-level={open !== null ? (item.depth ?? 0) + 1 : undefined}
    >
      {/* the row is as wide as the pane, but only its columns take the mouse: beside them is background */}
      <div className="row-cells" style={{ width }}>
      {columns.map((c) =>
        c.id === "name" ? (
          <div key="name" className={`cell name${open !== null ? " tree" : ""}`} style={{ width: c.width, paddingLeft: item.depth ? 4 + item.depth * STEP : undefined }}>
            {open !== null &&
              (item.isDir ? (
                <button
                  className={`disclose${open ? " open" : ""}`}
                  tabIndex={-1}
                  aria-label={open ? t("Close folder") : t("Open folder here")}
                  onMouseDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggle(item, !open);
                  }}
                >
                  <ChevronRight size={12} strokeWidth={2.4} />
                </button>
              ) : (
                <span className="disclose" />
              ))}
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
  /** folders can be opened in place */
  tree?: boolean;
}

export function DetailsView({ pane, tab, dir, items, compact, active, searching, tree }: Props) {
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
  const rowH = compact ? 22 : 26;
  const h = useItemHandlers(pane, tab.id, dir);
  const branches = useTree((s) => (tree ? s.byTab[tab.id]?.open : undefined));
  const onToggle = useCallback((item: FileItem, open: boolean) => (open ? void openBranch(tab.id, dir, item) : closeBranch(tab.id, item.path)), [tab.id, dir]);

  const virt = useVirtualizer({ count: items.length, getScrollElement: () => scrollRef.current, estimateSize: () => rowH, overscan: 12, scrollMargin: HEADER_H, scrollPaddingStart: HEADER_H });

  const [viewHeight, setViewHeight] = useState(0);
  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const measure = () => setViewHeight(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

  // a header dragged sideways moves its column; Name stays first
  const [moving, setMoving] = useState<{ id: ColumnId; dx: number } | null>(null);
  const moved = useRef(false);
  const startMove = (e: React.MouseEvent<HTMLElement>, id: ColumnId) => {
    moved.current = false;
    if (e.button !== 0 || id === "name" || id === "location") return;
    const x0 = e.clientX;
    const cells = [...e.currentTarget.parentElement!.querySelectorAll<HTMLElement>(".hcell")];
    const boxes = columns.map((c, i) => ({ id: c.id, box: cells[i].getBoundingClientRect() }));
    const own = boxes.find((b) => b.id === id)!.box;
    const move = (ev: MouseEvent) => {
      if (!moved.current && Math.abs(ev.clientX - x0) < 6) return;
      moved.current = true;
      setMoving({ id, dx: ev.clientX - x0 });
    };
    const up = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setMoving(null);
      if (!moved.current) return;
      const mid = own.left + own.width / 2 + ev.clientX - x0;
      const next = boxes.find((b) => b.id !== id && b.id !== "name" && b.id !== "location" && mid < b.box.left + b.box.width / 2)?.id;
      const all = useSettings.getState().columns;
      const rest = all.filter((c) => c.id !== id);
      const at = next ? rest.findIndex((c) => c.id === next) : Math.max(...rest.map((c, i) => (c.visible ? i + 1 : 0)));
      setSettings({ columns: [...rest.slice(0, at), all.find((c) => c.id === id)!, ...rest.slice(at)] });
    };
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
                className={`hcell ${c.id}${sorted ? " sorted" : ""}${c.id === "name" && tree ? " tree" : ""}${moving?.id === c.id ? " moving" : ""}`}
                style={{ width: c.width, transform: moving?.id === c.id ? `translateX(${moving.dx}px)` : undefined }}
                onMouseDown={(e) => startMove(e, c.id)}
                onClick={() => !moved.current && sortKey && setSort(sortKey, pane)}
                role="columnheader"
              >
                <span className="truncate">{titles[c.id]}</span>
                {sorted && (tab.sort.dir === 1 ? <ChevronUp size={12} strokeWidth={2.4} /> : <ChevronDown size={12} strokeWidth={2.4} />)}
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
            const chosen = sel.selected.has(item.path);
            const beside = (i: number) => chosen && !!items[i] && sel.selected.has(items[i].path);
            return (
              <Row
                key={item.path}
                item={item}
                index={v.index}
                columns={columns}
                selected={chosen}
                joinsUp={beside(v.index - 1)}
                joinsDown={beside(v.index + 1)}
                focused={sel.focus === item.path}
                renaming={renaming === item.path}
                tabId={tab.id}
                top={v.start - HEADER_H}
                height={rowH}
                showExtensions={showExtensions}
                h={h}
                iconSize={compact ? 16 : 18}
                width={rowWidth}
                open={tree ? !!branches?.[item.path.toLowerCase()] : null}
                onToggle={onToggle}
              />
            );
          })}
          {marquee.rect && <div className="marquee" style={{ left: marquee.rect.x, top: marquee.rect.y, width: marquee.rect.w, height: marquee.rect.h }} />}
        </div>
        {items.length > 0 && <Stripes from={items.length} top={HEADER_H + virt.getTotalSize()} height={rowH} space={viewHeight} width={totalWidth} />}
      </div>
    </div>
  );
}

/** The striped rows go on below the last item, down to the end of the pane. */
function Stripes({ from, top, height, space, width }: { from: number; top: number; height: number; space: number; width: number }) {
  const left = space - top;
  if (left <= 0) return null;
  return (
    <div className="stripes" style={{ top, height: left, minWidth: width - 16 }} aria-hidden>
      {Array.from({ length: Math.ceil(left / height) }, (_, i) => ((from + i) % 2 ? <i key={i} style={{ top: i * height, height }} /> : null))}
    </div>
  );
}
