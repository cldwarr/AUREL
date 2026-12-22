import { ChevronDown, ChevronLeft, ChevronRight, Columns2, Ellipsis, History, PanelLeft, PanelRight, Plus, Search, Share, SlidersHorizontal, Tag, X } from "lucide-react";
import { memo, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { canShare, ctx, navigate, setView, shareItems } from "../actions";
import { api } from "../ipc/api";
import { crumbs, isVirtual } from "../lib/path";
import { everythingReady, useSearch } from "../state/search";
import { useTabSelection } from "../state/selection";
import { useSettings, type ViewMode } from "../state/settings";
import { labelForPath } from "../state/system";
import { reportError, useUi, type MenuItem } from "../state/ui";
import { currentPath, useWorkspace, type PaneId, type Tab } from "../state/workspace";
import { hasFilters } from "../lib/searchFilters";
import { arrangeMenu, moreMenu, tagMenu, viewMenu } from "../menus";
import { ArrangeGlyph, ColumnsGlyph, GalleryGlyph, IconsGlyph, ListGlyph } from "./icons";
import { Glass } from "./liquid/Glass";
import { Segmented } from "./liquid/controls";

import { t } from "../i18n";

/** One line weight for every icon of the toolbar. */
const ICON = { size: 18, strokeWidth: 1.6 };

const views: { id: ViewMode; icon: () => ReactNode; label: string; key: string }[] = [
  { id: "icons", icon: IconsGlyph, label: t("Icons"), key: "Ctrl+1" },
  { id: "details", icon: ListGlyph, label: t("List"), key: "Ctrl+2" },
  { id: "columns", icon: ColumnsGlyph, label: t("Columns"), key: "Ctrl+3" },
  { id: "gallery", icon: GalleryGlyph, label: t("Gallery"), key: "Ctrl+4" },
];
const viewOptions = views.map((v) => ({ value: v.id, label: <v.icon />, title: `${v.label} (${v.key})` }));
/** The compact list is the list with lower rows: the same button stands for both. */
const segmentOf = (view: ViewMode): ViewMode => (view === "list" ? "details" : view);

function useTab(pane: PaneId) {
  return useWorkspace((s) => {
    const p = s.panes[pane];
    return p.tabs.find((t) => t.id === p.active) ?? p.tabs[0];
  });
}

/** A toolbar button that opens a menu under itself; a second press closes it. */
function MenuButton({ items, title, className = "tb-btn", disabled, children }: { items: (x: number, y: number) => MenuItem[]; title: string; className?: string; disabled?: boolean; children: ReactNode }) {
  const id = useId();
  const open = useUi((s) => s.menu?.owner === id);
  const wasOpen = useRef(false);
  return (
    <button
      className={`${className}${open ? " open" : ""}`}
      title={title}
      aria-label={title}
      aria-haspopup="menu"
      aria-expanded={open}
      disabled={disabled}
      onMouseDown={() => (wasOpen.current = open)}
      onClick={(e) => {
        if (e.detail === 0 || !wasOpen.current) {
          const r = e.currentTarget.getBoundingClientRect();
          useUi.getState().openMenu({ owner: id, x: r.left, y: r.bottom + 6, items: items(r.left, r.bottom + 6) });
        }
        wasOpen.current = false;
      }}
    >
      {children}
    </button>
  );
}

/** The path as text (Ctrl+L, a press on the title, or beside the path at the bottom). */
function PathField({ pane, path, onClose }: { pane: PaneId; path: string; onClose: () => void }) {
  const [value, setValue] = useState(isVirtual(path) ? "" : path);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const submit = async () => {
    const v = value.trim();
    if (!v) return onClose();
    try {
      const r = await api.resolvePath(v, isVirtual(path) ? undefined : path);
      onClose();
      if (r.isDir) navigate(r.path, pane);
      else await api.openPath(r.path);
    } catch (e) {
      reportError(e, t("Can't find"));
    }
  };
  return (
    <div className="address" data-glass-host="">
      <Glass look="field" />
      <input
        ref={input}
        className="address-input"
        value={value}
        spellCheck={false}
        placeholder={t("Folder path")}
        aria-label={t("Folder path")}
        onChange={(e) => setValue(e.target.value)}
        onBlur={onClose}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
          if (e.key === "Escape") onClose();
          e.stopPropagation();
        }}
      />
    </div>
  );
}

/** The folder's name. A press edits the path, a right click lists the folders above. */
function Title({ pane, path }: { pane: PaneId; path: string }) {
  const [editing, setEditing] = useState(false);
  const focusAddress = useUi((s) => s.focusAddress);
  const openMenu = useUi((s) => s.openMenu);
  const asked = useRef(focusAddress);
  useEffect(() => {
    if (focusAddress === asked.current) return;
    asked.current = focusAddress;
    if (useWorkspace.getState().activePane === pane) setEditing(true);
  }, [focusAddress, pane]);
  if (editing) return <PathField pane={pane} path={path} onClose={() => setEditing(false)} />;
  const list = crumbs(path, labelForPath);
  const hint = t("Click to type a path (Ctrl+L)");
  return (
    <div className="tb-title" data-tauri-drag-region>
      <button
        className="truncate"
        title={isVirtual(path) ? hint : `${path}\n${hint}`}
        onClick={() => setEditing(true)}
        onContextMenu={(e) => {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          openMenu({ x: r.left, y: r.bottom + 6, items: [...list].reverse().map((c, i) => ({ id: c.path, label: c.label, checked: i === 0, run: () => i > 0 && navigate(c.path, pane) })) });
        }}
      >
        {list[list.length - 1]?.label ?? path}
      </button>
    </div>
  );
}

/** A round button that opens into a field, and stays open while there is something in it. */
function SearchField({ pane, tab }: { pane: PaneId; tab: Tab }) {
  const ref = useRef<HTMLInputElement>(null);
  const focusSearch = useUi((s) => s.focusSearch);
  const everything = useSearch((s) => everythingReady(s.status));
  const history = useSearch((s) => s.history);
  const [focused, setFocused] = useState(false);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const query = tab.query;
  const filtersOn = hasFilters(tab.filters);
  const wide = focused || !!query || filtersOn || !!tab.searchOpen;
  const focus = () => {
    setFocused(true);
    ref.current?.focus();
  };
  const asked = useRef(focusSearch);
  useEffect(() => {
    if (focusSearch === asked.current) return;
    asked.current = focusSearch;
    if (useWorkspace.getState().activePane === pane) focus();
  }, [focusSearch, pane]);
  const update = (patch: Partial<Tab>) => useWorkspace.getState().updateTab(pane, tab.id, patch);
  const q = query.trim().toLowerCase();
  const suggestions = open ? history.filter((h) => h.toLowerCase() !== q && (!q || h.toLowerCase().includes(q))).slice(0, 8) : [];
  const pick = (s: string) => {
    update({ query: s });
    useSearch.getState().remember(s);
    setOpen(false);
    ref.current?.blur();
  };
  const hint = everything ? t("Search with Everything") : t("Search");
  return (
    <div className={`search${wide ? " wide" : ""}${query ? " has-value" : ""}`} data-glass-host="">
      <Glass look="field" />
      <button className="search-open" tabIndex={wide ? -1 : 0} aria-label={hint} title={`${hint} (Ctrl+F)`} onMouseDown={(e) => e.preventDefault()} onClick={focus}>
        <Search size={17} strokeWidth={1.8} />
      </button>
      <input
        ref={ref}
        tabIndex={wide ? 0 : -1}
        placeholder={hint}
        title={everything ? t("Searches this folder and its subfolders. Everything syntax works: ext:pdf  size:>100mb  dm:thisweek") : undefined}
        value={query}
        spellCheck={false}
        role="combobox"
        aria-expanded={suggestions.length > 0}
        aria-autocomplete="list"
        onFocus={() => {
          setFocused(true);
          setOpen(true);
          setHi(-1);
        }}
        onBlur={() => {
          setFocused(false);
          setOpen(false);
          useSearch.getState().remember(query);
        }}
        onChange={(e) => {
          update({ query: e.target.value });
          setOpen(true);
          setHi(-1);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            if (suggestions.length) return setOpen(false);
            update({ query: "", filters: undefined, searchOpen: false });
            ref.current?.blur();
          } else if (e.key === "ArrowDown" && suggestions.length) {
            e.preventDefault();
            setHi((i) => Math.min(suggestions.length - 1, i + 1));
          } else if (e.key === "ArrowUp" && suggestions.length) {
            e.preventDefault();
            setHi((i) => Math.max(-1, i - 1));
          } else if (e.key === "Enter") {
            if (hi >= 0 && suggestions[hi]) return pick(suggestions[hi]);
            useSearch.getState().remember(query);
            ref.current?.blur();
          } else if (e.key === "ArrowDown") ref.current?.blur();
        }}
      />
      <button
        className={`search-filter${filtersOn || tab.searchOpen ? " on" : ""}`}
        tabIndex={wide ? 0 : -1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => update({ searchOpen: !(tab.searchOpen || filtersOn), ...(tab.searchOpen || filtersOn ? { filters: undefined } : {}) })}
        title={t("Filters: kind, size, date")}
        aria-label={t("Filters: kind, size, date")}
        aria-pressed={filtersOn || !!tab.searchOpen}
      >
        <SlidersHorizontal size={13} />
      </button>
      {query && (
        <button className="search-clear" onClick={() => update({ query: "" })} aria-label={t("Clear")}>
          <X size={11} strokeWidth={2.6} />
        </button>
      )}
      {suggestions.length > 0 && (
        <div
          className="search-history"
          role="listbox"
          onMouseDown={(e) => e.preventDefault()}
          data-glass-host=""
        >
          <Glass look="panel" />
          <div className="sh-title muted">{t("Recent searches")}</div>
          {suggestions.map((s, i) => (
            <div key={s} role="option" aria-selected={i === hi} className={`sh-item${i === hi ? " active" : ""}`} onClick={() => pick(s)} onMouseEnter={() => setHi(i)}>
              <History size={12} className="muted" />
              <span className="truncate grow">{s}</span>
              <button
                className="sh-remove"
                aria-label={t("Remove from history")}
                title={t("Remove from history")}
                onClick={(e) => {
                  e.stopPropagation();
                  useSearch.getState().forget(s);
                }}
              >
                <X size={11} />
              </button>
            </div>
          ))}
          <button className="link small sh-clear" onClick={() => useSearch.getState().clearHistory()}>
            {t("Clear search history")}
          </button>
        </div>
      )}
    </div>
  );
}

/** Share and tag work on the selection. */
function SelectionButtons({ pane, tab }: { pane: PaneId; tab: Tab }) {
  const n = useTabSelection(tab.id).selected.size;
  const selected = n ? ctx(pane).selected : [];
  return (
    <>
      <button className="tb-btn sel-btn" disabled={!canShare(selected)} title={t("Share")} aria-label={t("Share")} onClick={() => shareItems(ctx(pane).selected)}>
        <Share {...ICON} size={17} />
      </button>
      <MenuButton className="tb-btn sel-btn" disabled={!selected.length} title={t("Tags")} items={() => tagMenu(ctx(pane).selected)}>
        <Tag {...ICON} size={17} />
      </MenuButton>
    </>
  );
}

export const Toolbar = memo(function Toolbar({ pane }: { pane: PaneId }) {
  const tab = useTab(pane);
  const path = currentPath(tab);
  const showPreview = useSettings((s) => s.showPreview);
  const sidebarVisible = useSettings((s) => s.sidebarVisible);
  const set = useSettings((s) => s.set);
  const dual = useWorkspace((s) => s.dual);
  const w = useWorkspace.getState;
  const openMenu = useUi((s) => s.openMenu);

  const historyMenu = (e: React.MouseEvent, dir: -1 | 1) => {
    e.preventDefault();
    const items = [];
    for (let i = tab.index + dir; i >= 0 && i < tab.history.length && items.length < 15; i += dir) {
      const idx = i;
      const p = tab.history[i];
      items.push({ id: String(i), label: crumbs(p, labelForPath).slice(-1)[0]?.label ?? p, run: () => w().goHistory(pane, idx) });
    }
    if (items.length) openMenu({ x: e.clientX, y: e.clientY, items });
  };

  return (
    <div className="toolbar" data-tauri-drag-region>
      <div className="tb-row" data-tauri-drag-region>
        {!sidebarVisible && pane === "left" && (
          <div className="glass-group" data-glass-host="">
            <Glass look="field" />
            <button className="tb-btn" onClick={() => set({ sidebarVisible: true })} title={t("Toggle sidebar (Ctrl+Alt+S)")}>
              <PanelLeft {...ICON} />
            </button>
          </div>
        )}
        <div className="glass-group nav" role="toolbar" aria-label={t("Navigation")} data-glass-host="">
          <Glass look="field" />
          <button className="tb-btn" disabled={tab.index === 0} onClick={() => w().back(pane)} onContextMenu={(e) => historyMenu(e, -1)} title={t("Back (Alt+←)")}>
            <ChevronLeft size={20} strokeWidth={2} />
          </button>
          <i className="tb-line" />
          <button className="tb-btn" disabled={tab.index >= tab.history.length - 1} onClick={() => w().forward(pane)} onContextMenu={(e) => historyMenu(e, 1)} title={t("Forward (Alt+→)")}>
            <ChevronRight size={20} strokeWidth={2} />
          </button>
        </div>
        <Title key={tab.id} pane={pane} path={path} />
        <div className="glass-group views" data-glass-host="">
          <Glass look="field" />
          <Segmented slide label={t("View")} value={segmentOf(tab.view)} onChange={(v) => setView(v, pane)} options={viewOptions} />
        </div>
        <div className="glass-group view-menu" data-glass-host="">
          <Glass look="field" />
          <MenuButton className="tb-btn drop" title={t("View")} items={() => viewMenu(pane)}>
            {viewOptions.find((v) => v.value === segmentOf(tab.view))?.label}
            <ChevronDown size={12} strokeWidth={2.2} />
          </MenuButton>
        </div>
        <div className="glass-group arrange" data-glass-host="">
          <Glass look="field" />
          <MenuButton className="tb-btn drop" title={t("Sort and arrange")} items={() => arrangeMenu(pane)}>
            <ArrangeGlyph />
            <ChevronDown size={12} strokeWidth={2.2} />
          </MenuButton>
        </div>
        <div className="glass-group" data-glass-host="">
          <Glass look="field" />
          <SelectionButtons pane={pane} tab={tab} />
          <MenuButton title={t("More")} items={(x, y) => moreMenu(pane, x, y)}>
            <Ellipsis size={19} strokeWidth={1.8} />
          </MenuButton>
        </div>
        <div className="glass-group extras" data-glass-host="">
          <Glass look="field" />
          <button className="tb-btn" onClick={() => w().newTab(pane, path)} title={t("New tab (Ctrl+T)")} aria-label={t("New Tab")}>
            <Plus {...ICON} size={19} />
          </button>
          <button className={`tb-btn${showPreview ? " on" : ""}`} aria-pressed={showPreview} onClick={() => set({ showPreview: !showPreview })} title={t("Preview pane (Alt+P)")}>
            <PanelRight {...ICON} />
          </button>
          <button className={`tb-btn${dual ? " on" : ""}`} aria-pressed={dual} onClick={() => w().toggleDual()} title={t("Dual pane (Ctrl+Shift+D)")}>
            <Columns2 {...ICON} />
          </button>
        </div>
        <SearchField key={`s${tab.id}`} pane={pane} tab={tab} />
      </div>
    </div>
  );
});
