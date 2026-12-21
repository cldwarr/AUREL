import { ChevronRight } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  active,
  focused,
  renaming,
  tabId,
  showExtensions,
  onMouseDown,
  onDoubleClick,
  onContextMenu,
  dragProps,
}: {
  item: FileItem;
  selected: boolean;
  active: boolean;
  focused?: boolean;
  renaming?: boolean;
  tabId: string;
  showExtensions: boolean;
  onMouseDown: (e: React.MouseEvent) => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  dragProps?: Record<string, unknown>;
}) {
  const cut = useIsCut(item.path);
  return (
    <div
      data-path={item.path}
      data-drop-path={item.isDir ? item.path : undefined}
      className={`col-item${selected ? (active ? " selected" : " selected inactive") : ""}${focused ? " focused" : ""}${cut || item.hidden ? " dim" : ""}`}
      onMouseDown={onMouseDown}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      title={item.name}
      {...dragProps}
    >
      <FileIcon item={item} size={16} />
      {renaming ? <RenameField tabId={tabId} item={item} /> : <span className="truncate grow">{displayName(item, showExtensions)}</span>}
      {item.isDir && <ChevronRight size={13} className="col-chevron" />}
    </div>
  );
});

/** Scrolls an item into view inside its own column only. `scrollIntoView` would also
 *  scroll the horizontal strip of columns away from the current folder. */
function revealVertically(el: Element | null | undefined) {
  const box = el?.closest(".column-scroll") as HTMLElement | null;
  if (!el || !box) return;
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  if (r.top < b.top) box.scrollTop -= b.top - r.top;
  else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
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
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    revealVertically(ref.current?.querySelector(".col-item.selected"));
  }, [items, next]);
  return (
    <div className="column" style={{ width }} ref={ref}>
      <div className="column-scroll">
        {items?.map((it) => (
          <ColItem
            key={it.path}
            item={it}
            tabId=""
            showExtensions={showExtensions}
            selected={samePath(it.path, next)}
            active={false}
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              useWorkspace.getState().setActivePane(pane);
              if (it.isDir) useWorkspace.getState().navigate(pane, it.path);
              else void api.openPath(it.path);
            }}
          />
        ))}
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

  const chain = isVirtual(dir) ? [] : crumbs(dir).filter((c) => !isVirtual(c.path)).map((c) => c.path);
  const ancestors = chain.slice(0, -1);
  const focusItem = sel.focus ? items.find((i) => i.path === sel.focus && sel.selected.has(i.path)) : undefined;
  const single = sel.selected.size === 1 ? focusItem : undefined;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ left: el.scrollWidth, behavior: dirChanged(el, dir) ? "auto" : "smooth" });
  }, [dir, single?.path]);

  useEffect(() => {
    revealVertically(scrollRef.current?.querySelector(".column.current .col-item.focused"));
  }, [sel.focus]);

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
        <div className="column-scroll" onMouseDown={h.onBackgroundMouseDown}>
          {items.map((it) => (
            <ColItem
              key={it.path}
              item={it}
              tabId={tab.id}
              showExtensions={showExtensions}
              selected={sel.selected.has(it.path)}
              focused={sel.focus === it.path}
              active={active}
              renaming={renaming === it.path}
              onMouseDown={(e) => h.onItemMouseDown(e, it)}
              onDoubleClick={(e) => h.onItemDoubleClick(e, it)}
              onContextMenu={(e) => h.onItemContextMenu(e, it)}
              dragProps={{ draggable: true, onDragStart: (e: React.DragEvent) => h.onItemDragStart(e, it), ...h.folderDropProps(it) }}
            />
          ))}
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
