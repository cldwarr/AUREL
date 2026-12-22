import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FileIcon } from "../components/FileIcon";
import { InfoPanel } from "../components/InfoPanel";
import { api } from "../ipc/api";
import { crumbs, isVirtual, samePath } from "../lib/path";
import { toItem, type FileItem } from "../state/listing";
import { useTabSelection } from "../state/selection";
import { useSettings } from "../state/settings";
import { filterAndSort } from "../state/view";
import { useUi } from "../state/ui";
import { displayName } from "../state/view";
import { useWorkspace, type PaneId, type Tab } from "../state/workspace";
import { useIsCut, useItemHandlers } from "./interactions";
import { RenameField } from "./RenameField";

import { t } from "../i18n";
const NONE: FileItem[] = [];
/** Ancestor folder listings (cached per path while the view is open). */
function useAncestorListing(path: string, version: number) {
  const [items, setItems] = useState<FileItem[] | null>(null);
  const showHidden = useSettings((s) => s.showHidden);
  const showSystem = useSettings((s) => s.showSystem);
  const foldersFirst = useSettings((s) => s.foldersFirst);
  useEffect(() => {
    let alive = true;
    const acc: FileItem[] = [];
    api
      .listDir(path, (b) => b.forEach((e) => acc.push(toItem(path, e))))
      .then(() => alive && setItems(filterAndSort(acc, { showHidden, showSystem, foldersFirst, sort: { key: "name", dir: 1 }, query: "" })))
      .catch(() => alive && setItems([]));
    return () => {
      alive = false;
    };
  }, [path, version, showHidden, showSystem, foldersFirst]);
  return items;
}

const ColItem = memo(function ColItem({
  item,
  selected,
  joins = "",
  active,
  focused,
  renaming,
  tabId,
  showExtensions,
  top,
  h,
  onPick,
}: {
  item: FileItem;
  selected: boolean;
  /** joins-up / joins-down: the rows beside it are chosen too */
  joins?: string;
  active: boolean;
  focused?: boolean;
  renaming?: boolean;
  tabId: string;
  showExtensions: boolean;
  top: number;
  /** the current folder: full item behaviour */
  h?: ReturnType<typeof useItemHandlers>;
  /** a folder above it: a press opens the item */
  onPick?: (item: FileItem) => void;
}) {
  const cut = useIsCut(item.path);
  return (
    <div
      data-path={item.path}
      data-drop-path={item.isDir ? item.path : undefined}
      className={`col-item${selected ? (active ? " selected" : " selected inactive") : ""}${selected ? joins : ""}${focused ? " focused" : ""}${cut || item.hidden ? " dim" : ""}`}
      style={{ transform: `translateY(${top}px)` }}
      onMouseDown={(e) => (h ? h.onItemMouseDown(e, item) : e.button === 0 && onPick?.(item))}
      onDoubleClick={h && ((e) => h.onItemDoubleClick(e, item))}
      onContextMenu={h && ((e) => h.onItemContextMenu(e, item))}
      draggable={!!h}
      onDragStart={h && ((e) => h.onItemDragStart(e, item))}
      {...h?.folderDropProps(item)}
      title={item.name}
    >
      <FileIcon item={item} size={16} />
      {renaming ? <RenameField tabId={tabId} item={item} /> : <span className="truncate grow">{displayName(item, showExtensions)}</span>}
      {item.isDir && <ChevronRight size={13} className="col-chevron" />}
    </div>
  );
});

const ROW = 26;

/** Classes that make chosen rows one block with the chosen rows beside them. */
export const joinsOf = (i: number, chosen: (i: number) => boolean) => (chosen(i - 1) ? " joins-up" : "") + (chosen(i + 1) ? " joins-down" : "");

/** The rows of one column that are on screen; `reveal` is the path to keep in view (in this column only). */
function useColumnRows(items: FileItem[], reveal: string | null | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const virt = useVirtualizer({ count: items.length, getScrollElement: () => ref.current, estimateSize: () => ROW, overscan: 10, paddingStart: 4, paddingEnd: 4 });
  const at = useMemo(() => (reveal ? items.findIndex((i) => samePath(i.path, reveal)) : -1), [items, reveal]);
  useEffect(() => {
    if (at >= 0) virt.scrollToIndex(at, { align: "auto" });
  }, [reveal, at >= 0]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ref, virt };
}

/** True the first time a strip shows `dir`: jump there instead of animating across many columns. */
function dirChanged(el: HTMLElement, dir: string) {
  const changed = el.dataset.dir !== dir;
  el.dataset.dir = dir;
  return changed;
}

function AncestorColumn({ pane, path, next, width, version, onResize }: { pane: PaneId; path: string; next: string; width: number; version: number; onResize: (e: React.MouseEvent) => void }) {
  const items = useAncestorListing(path, version);
  const showExtensions = useSettings((s) => s.showExtensions);
  const { ref, virt } = useColumnRows(items ?? NONE, next);
  const onPick = useCallback(
    (it: FileItem) => {
      useWorkspace.getState().setActivePane(pane);
      if (it.isDir) useWorkspace.getState().navigate(pane, it.path);
      else void api.openPath(it.path);
    },
    [pane],
  );
  return (
    <div className="column" style={{ width }}>
      <div className="column-scroll" ref={ref}>
        <div className="column-rows" style={{ height: virt.getTotalSize() }}>
          {items &&
            virt.getVirtualItems().map((v) => {
              const it = items[v.index];
              return it && <ColItem key={it.path} item={it} tabId="" showExtensions={showExtensions} selected={samePath(it.path, next)} active={false} top={v.start} onPick={onPick} />;
            })}
        </div>
      </div>
      <div className="column-resize" onMouseDown={onResize} />
    </div>
  );
}

export function ColumnView({ pane, tab, dir, items, active, version }: { pane: PaneId; tab: Tab; dir: string; items: FileItem[]; active: boolean; version: number }) {
  const width = useSettings((s) => s.columnWidth);
  const setSettings = useSettings((s) => s.set);
  const showExtensions = useSettings((s) => s.showExtensions);
  const sel = useTabSelection(tab.id);
  const renaming = useUi((s) => (s.renaming?.tab === tab.id ? s.renaming.path : null));
  const h = useItemHandlers(pane, tab.id, dir);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { ref: rowsRef, virt } = useColumnRows(items, sel.focus);

  const chain = isVirtual(dir) ? [] : crumbs(dir).filter((c) => !isVirtual(c.path)).map((c) => c.path);
  const ancestors = chain.slice(0, -1);
  const focusItem = sel.focus ? items.find((i) => i.path === sel.focus && sel.selected.has(i.path)) : undefined;
  const single = sel.selected.size === 1 ? focusItem : undefined;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ left: el.scrollWidth, behavior: dirChanged(el, dir) ? "auto" : "smooth" });
  }, [dir, single?.path]);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = width;
    const move = (ev: MouseEvent) => setSettings({ columnWidth: Math.min(520, Math.max(160, w0 + ev.clientX - x0)) });
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <div ref={scrollRef} className={`columns${active ? " active" : ""}`}>
      {ancestors.map((p, i) => (
        <AncestorColumn key={p} pane={pane} path={p} next={chain[i + 1]} width={width} version={version} onResize={startResize} />
      ))}
      <div
        className="column current"
        data-drop-path={dir}
        style={{ width }}
        onMouseDown={h.onBackgroundMouseDown}
        onContextMenu={h.onBackgroundContextMenu}
        {...h.backgroundDropProps}
      >
        <div className="column-scroll" ref={rowsRef} onMouseDown={h.onBackgroundMouseDown}>
          <div className="column-rows" style={{ height: virt.getTotalSize() }} onMouseDown={h.onBackgroundMouseDown}>
            {virt.getVirtualItems().map((v) => {
              const it = items[v.index];
              return (
                it && (
                  <ColItem
                    key={it.path}
                    item={it}
                    tabId={tab.id}
                    showExtensions={showExtensions}
                    selected={sel.selected.has(it.path)}
                    joins={joinsOf(v.index, (i) => !!items[i] && sel.selected.has(items[i].path))}
                    focused={sel.focus === it.path}
                    active={active}
                    renaming={renaming === it.path}
                    top={v.start}
                    h={h}
                  />
                )
              );
            })}
          </div>
          {items.length === 0 && <div className="col-empty">{t("Empty folder")}</div>}
        </div>
        <div className="column-resize" onMouseDown={startResize} />
      </div>
      {single && (
        <div className="column preview-col" style={{ width: Math.max(width, 280) }}>
          <InfoPanel items={[single]} />
        </div>
      )}
    </div>
  );
}
