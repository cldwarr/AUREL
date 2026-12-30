import { getCurrentWindow } from "@tauri-apps/api/window";
import { noteOpened } from "../lib/recent";
import { dateOptions, hasFilters, kindOptions, NO_FILTERS, sizeOptions, type SearchFilters } from "../lib/searchFilters";
import { FolderOpen, Lock, RefreshCw, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { refresh } from "../actions";
import { api } from "../ipc/api";
import { formatSize, plural } from "../lib/format";
import { basename, displayName, inArchive, isItemList, isShellPath, isVirtual, samePath, VIRTUAL, volumeOf } from "../lib/path";
import { useListing, type FileItem } from "../state/listing";
import { Select } from "./Select";
import { everythingReady, needsStart, useSearch, type SearchEngine, type SearchResult, type SearchScope } from "../state/search";
import { useSelection, useTabSelection } from "../state/selection";
import { useSettings } from "../state/settings";
import { labelForPath, useSystem } from "../state/system";
import { useUi } from "../state/ui";
import { canOpenInPlace, keepTree } from "../state/tree";
import { useVisibleItems } from "../state/view";
import { currentPath, useWorkspace, type PaneId, type Tab } from "../state/workspace";
import type { EverythingStatus } from "../ipc/types";
import { ColumnView } from "../views/ColumnView";
import { DetailsView } from "../views/DetailsView";
import { GalleryView } from "../views/GalleryView";
import { IconView } from "../views/IconView";
import { NetworkView, RecycleBinView, ThisPCView } from "../views/PlacesViews";
import { InfoPanel } from "./InfoPanel";
import { PathBar } from "./PathBar";
import { TabStrip } from "./TabStrip";
import { Toolbar } from "./Toolbar";
import { Segmented } from "./controls";

import { t, trError } from "../i18n";
const windowLabel = getCurrentWindow().label;
const NO_ITEMS: FileItem[] = [];

function useActiveTab(pane: PaneId) {
  return useWorkspace((s) => {
    const p = s.panes[pane];
    return p.tabs.find((t) => t.id === p.active) ?? p.tabs[0];
  });
}

function StatusBar({ pane, items, selected, path, loading, hiddenCount, search }: { pane: PaneId; items: FileItem[]; selected: FileItem[]; path: string; loading: boolean; hiddenCount: number; search?: SearchResult }) {
  const drive = useSystem((s) => s.drives.find((d) => !isVirtual(path) && volumeOf(d.path) === volumeOf(path)));
  const selSize = selected.reduce((a, i) => a + (i.isDir && !i.sizeKnown ? 0 : i.size), 0);
  return (
    <div className="statusbar tnum">
      <PathBar pane={pane} path={path} selected={selected.length === 1 ? selected[0] : undefined} />
      {loading && <span className="status-loading" />}
      <span className="status-text">
        {selected.length > 0
          ? t("{items} selected{size} of {total}", { items: plural(selected.length, "item"), size: selSize ? ` · ${formatSize(selSize)}` : "", total: items.length })
          : plural(items.length, search ? "result" : "item")}
        {search && search.total > search.items.length && <span className="muted"> · {t("first {n} of {total}", { n: search.items.length, total: search.total })}</span>}
        {!search && hiddenCount > 0 && <span className="muted"> · {t("{n} hidden", { n: hiddenCount })}</span>}
        {drive?.ready && drive.total > 0 && <span className="muted"> · {t("{size} available", { size: formatSize(drive.free) })}</span>}
      </span>
    </div>
  );
}

function ErrorState({ message, kind, path, pane }: { message: string; kind: string; path: string; pane: PaneId }) {
  return (
    <div className="empty-state">
      {kind === "PermissionDenied" ? <Lock size={40} strokeWidth={1.2} /> : <FolderOpen size={40} strokeWidth={1.2} />}
      <div className="empty-title">{kind === "PermissionDenied" ? t("Access denied") : kind === "NotFound" ? t("This location doesn't exist") : t("Can't open this location")}</div>
      <div className="muted empty-msg">{message}</div>
      <div className="empty-actions">
        <button className="btn" onClick={() => refresh(pane)}>
          <RefreshCw size={13} />{" "}{t("Try Again")}
        </button>
        {kind === "PermissionDenied" && (
          <button className="btn" onClick={() => api.openInExplorer(path)}>
            {t("Open in File Explorer")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Kind / size / date filters, as compact selects. */
function FilterChips({ pane, tab }: { pane: PaneId; tab: Tab }) {
  const f = tab.filters ?? NO_FILTERS;
  const set = (patch: Partial<SearchFilters>) => useWorkspace.getState().updateTab(pane, tab.id, { filters: { ...f, ...patch } });
  const chip = <K extends keyof SearchFilters>(key: K, label: string, options: [SearchFilters[K], string][]) => (
    <Select className={`chip${f[key] !== "any" ? " on" : ""}`} label={label} value={f[key]} options={options} onChange={(v) => set({ [key]: v } as Partial<SearchFilters>)} />
  );
  return (
    <div className="chips">
      {chip("kind", t("Kind"), kindOptions())}
      {chip("size", t("Size"), sizeOptions())}
      {chip("date", t("Date Modified"), dateOptions())}
      {hasFilters(f) && (
        <button className="link small" onClick={() => useWorkspace.getState().updateTab(pane, tab.id, { filters: undefined })}>
          {t("Reset")}
        </button>
      )}
    </div>
  );
}

const ENGINE_LABEL = (): Record<SearchEngine, string> => ({
  everything: t("Everything"),
  index: t("AUREL index"),
  windows: t("Windows Search"),
  folder: t("Folder scan"),
  content: t("Contents"),
  none: "",
});

/** Shown under the toolbar while searching or filtering. */
function SearchBar({ pane, tab, path, filterOnly, scope, result, status }: { pane: PaneId; tab: Tab; path: string; filterOnly: boolean; scope: SearchScope; result?: SearchResult; status: EverythingStatus | null }) {
  const setScope = (scope: SearchScope) => useWorkspace.getState().updateTab(pane, tab.id, { scope });
  const setContents = (searchContents: boolean) => useWorkspace.getState().updateTab(pane, tab.id, { searchContents });
  const label = labelForPath(path) ?? (displayName(path) || basename(path) || path);
  const close = () => useWorkspace.getState().updateTab(pane, tab.id, { query: "", filters: undefined, searchOpen: false, searchContents: false });
  const evReady = everythingReady(status);
  const index = useSearch((s) => s.index);
  const starting = useSearch((s) => s.starting);
  const closeBtn = (
    <button className="icon-btn small-btn" onClick={close} title={t("Close search (Esc)")} aria-label={t("Close search (Esc)")}>
      <X size={13} />
    </button>
  );
  if (filterOnly)
    return (
      <div className="search-bar">
        <span className="muted">{t("Filtering “{folder}”", { folder: label })}</span>
        <FilterChips pane={pane} tab={tab} />
        <span className="grow" />
        {closeBtn}
      </div>
    );
  const engine = result?.engine;
  const contents = !!tab.searchContents;
  let info = "";
  if (result?.loading) info = contents ? t("Reading files…") : t("Searching…");
  else if (result?.error) info = trError(result.error.message);
  else if (engine === "none") info = t("Turn on the AUREL index or run Everything to search everywhere.");
  else if (contents && tab.query.trim().length < 2) info = t("Type at least 2 characters");
  else if (result) info = t("{n} found · {ms} ms", { n: result.total, ms: result.elapsedMs }) + (result.incomplete ? " · " + t("stopped early") : "");
  const badgeTitle =
    engine === "everything"
      ? t("Results from Everything {version}. Everything syntax works: ext:pdf  size:>100mb  dm:thisweek  *.log", { version: status?.version ?? "" })
      : engine === "index"
        ? t("AUREL's own index: {n} items, updated live. Syntax: words, *.log, ext:pdf;docx, folder:, file:", { n: (index?.entries ?? 0).toLocaleString() })
        : engine === "windows"
          ? t("Results from the Windows Search index")
          : engine === "folder"
            ? t("This folder is not indexed: AUREL reads it now")
            : engine === "content"
              ? result?.windows
                ? t("Text inside files: Windows Search plus files read by AUREL (text, code, Office documents)")
                : t("Text inside files read by AUREL: text, code and Office documents up to 64 MB")
              : "";
  return (
    <div className="search-bar">
      <Segmented
        text
        label={t("Search scope")}
        value={scope}
        onChange={setScope}
        options={[
          ...(isVirtual(path) ? [] : [{ value: "folder" as const, label: `“${label}”`, title: t("This folder and all its subfolders") }]),
          { value: "all" as const, label: evReady && !contents ? t("All drives") : t("Indexed folders"), title: evReady && !contents ? t("Every drive Everything indexes") : t("Every folder the AUREL index covers") },
        ]}
      />
      <Segmented
        text
        label={t("Search in")}
        value={contents ? "contents" : "names"}
        onChange={(v) => setContents(v === "contents")}
        options={[
          { value: "names", label: t("Names") },
          { value: "contents", label: t("Contents"), title: t("Search the text inside files") },
        ]}
      />
      <FilterChips pane={pane} tab={tab} />
      <span className="grow" />
      <span className="muted small tnum truncate" title={info}>{info}</span>
      {!contents &&
        (starting ? (
          <span className="muted small">{t("Starting Everything…")}</span>
        ) : (
          needsStart(status) && (
            <button className="link small" title={t("Everything is installed but not running: searches are slower and folder sizes are missing.")} onClick={() => void useSearch.getState().startEverything()}>
              {t("Start Everything")}
            </button>
          )
        ))}
      {engine && engine !== "none" && (
        <span className="ev-badge" title={badgeTitle}>
          {ENGINE_LABEL()[engine]}
        </span>
      )}
      {closeBtn}
    </div>
  );
}

export function Pane({ pane }: { pane: PaneId }) {
  const tab = useActiveTab(pane);
  const path = currentPath(tab);
  const isActive = useWorkspace((s) => s.activePane === pane);
  const dual = useWorkspace((s) => s.dual);
  const listing = useListing((s) => s.byKey[tab.id]);
  const evStatus = useSearch((s) => s.status);
  const useEv = useSettings((s) => s.useEverything);
  const evReady = !!evStatus?.available && evStatus.dbLoaded && useEv;
  const q = tab.query.trim();
  const scope: SearchScope = isVirtual(path) ? "all" : (tab.scope ?? "folder");
  const filters = tab.filters ?? NO_FILTERS;
  const filtered = hasFilters(filters);
  // inside an archive there is nothing to search below: the listing is filtered instead
  const filterOnly = inArchive(path);
  // Recent and tags: real files from many folders
  const list = isItemList(path);
  // a device folder (MTP) through the shell: a normal list, without disk-only features
  const shell = isShellPath(path);
  const contents = !!tab.searchContents;
  const searching = !filterOnly && (q.length > 0 || filtered);
  const search = useSearch((s) => (searching ? s.byTab[tab.id] : undefined));
  const listView = tab.view === "details" || tab.view === "list";
  const items = useVisibleItems(tab.id, tab.sort, tab.query, searching ? (search?.items ?? NO_ITEMS) : undefined, filters, listView);
  const sel = useTabSelection(tab.id);
  const showPreview = useSettings((s) => s.showPreview);
  const previewWidth = useSettings((s) => s.previewWidth);
  const setSettings = useSettings((s) => s.set);
  const [slow, setSlow] = useState(false);
  const lastPath = useRef<string>("");

  // load when the tab or its location changes
  useEffect(() => {
    if (!path) return;
    const l = useListing.getState().byKey[tab.id];
    const same = l && samePath(l.path, path);
    if (!same) {
      useSelection.getState().clear(tab.id);
      if (useUi.getState().renaming?.tab === tab.id) useUi.getState().set({ renaming: null });
    }
    keepTree(tab.id, path);
    void useListing.getState().load(tab.id, path, { soft: !!same });
    lastPath.current = path;
  }, [tab.id, path]);

  // visited folders feed the Recent view
  const noted = useRef("");
  useEffect(() => {
    if (!listing || listing.loading || listing.error || isVirtual(path) || inArchive(path) || samePath(noted.current, path)) return;
    noted.current = path;
    noteOpened(path, true);
  }, [listing, path]);

  // recursive search: Everything, the AUREL index, Windows Search or a folder walk (debounced in the store)
  useEffect(() => {
    if (!searching) return useSearch.getState().clear(tab.id);
    useSearch.getState().run(tab.id, { query: q, filters, scope, dir: path, sort: tab.sort, contents });
  }, [searching, q, filters, scope, path, tab.id, tab.sort, contents]);

  // folder sizes from Everything's index, refreshed after every (re)load of the folder
  const folderSizes = evReady && !!evStatus?.folderSizes;
  useEffect(() => {
    if (!folderSizes || isVirtual(path) || inArchive(path) || !listing || listing.loading || listing.error) return;
    let live = true;
    api
      .everythingFolderSizes(path)
      .then((sizes) => live && useListing.getState().applyFolderSizes(tab.id, path, sizes))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [folderSizes, path, tab.id, listing?.version, listing?.loading]); // eslint-disable-line react-hooks/exhaustive-deps

  // watch the visible folder for changes
  useEffect(() => {
    const key = `${windowLabel}:${pane}`;
    if (path && !isVirtual(path) && !inArchive(path)) void api.watchDir(key, path).catch(() => undefined);
    else void api.unwatchDir(key);
  }, [path, pane]);

  useEffect(() => {
    if (!listing?.loading) return setSlow(false);
    const t = window.setTimeout(() => setSlow(true), 350);
    return () => clearTimeout(t);
  }, [listing?.loading]);

  const selectedItems = useMemo(() => (sel.selected.size ? items.filter((i) => sel.selected.has(i.path)) : NO_ITEMS), [items, sel.selected]);
  const total = listing?.items.length ?? 0;
  // only items hidden by the hidden/system settings, not ones a query or filter leaves out
  const hiddenCount = q || filtered ? 0 : total - items.reduce((n, i) => (i.depth ? n : n + 1), 0);

  let content: React.ReactNode;
  if (searching) {
    const props = { pane, tab, dir: path, items, active: isActive };
    if (search?.error) content = <div className="empty-state"><div className="empty-title">{t("Search failed")}</div><div className="muted empty-msg">{trError(search.error.message)}</div></div>;
    else {
      if (tab.view === "icons") content = <IconView {...props} />;
      else if (tab.view === "gallery") content = <GalleryView {...props} />;
      else content = <DetailsView {...props} compact={tab.view === "list"} searching />;
      if (search && !search.loading && items.length === 0)
        content = (
          <div className="empty-wrap">
            {content}
            <div className="empty-overlay muted">{q ? t("No results for “{query}”", { query: q }) : t("Nothing matches these filters")}</div>
          </div>
        );
    }
  } else if (path === VIRTUAL.thisPC) content = <ThisPCView pane={pane} />;
  else if (path === VIRTUAL.recycle) content = <RecycleBinView pane={pane} />;
  else if (path === VIRTUAL.network) content = <NetworkView pane={pane} />;
  else if (listing?.error) content = <ErrorState message={trError(listing.error.message)} kind={listing.error.kind} path={path} pane={pane} />;
  else {
    const props = { pane, tab, dir: path, items, active: isActive };
    switch (tab.view) {
      case "icons":
        content = <IconView {...props} />;
        break;
      case "list":
        content = <DetailsView {...props} compact searching={list} tree={canOpenInPlace(path)} />;
        break;
      case "columns":
        content = <ColumnView {...props} version={listing?.version ?? 0} />;
        break;
      case "gallery":
        content = <GalleryView {...props} />;
        break;
      default:
        content = <DetailsView {...props} searching={list} tree={canOpenInPlace(path)} />;
    }
    if (!listing?.loading && items.length === 0 && tab.view !== "columns") {
      content = (
        <div className="empty-wrap">
          {content}
          {!tab.query && !filtered && !total && !list ? (
            <div className="empty-overlay muted folder-empty">
              <FolderOpen size={36} strokeWidth={1.3} />
              <strong>{t("This folder is empty")}</strong>
              {!inArchive(path) && !shell && <span>{t("Drop files here or press Ctrl+Shift+N to create a folder.")}</span>}
            </div>
          ) : (
            <div className="empty-overlay muted">
              {tab.query ? t("No items match “{query}”", { query: tab.query })
                : filtered ? t("Nothing matches these filters")
                : total > 0 ? t("All items are hidden")
                : path === VIRTUAL.recent ? t("Files and folders you open appear here") : t("No items have this tag")}
            </div>
          )}
        </div>
      );
    }
  }

  const startPreviewResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = previewWidth;
    const move = (ev: MouseEvent) => setSettings({ previewWidth: Math.min(640, Math.max(220, w0 - (ev.clientX - x0))) });
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const dirItem: FileItem | undefined =
    !isVirtual(path) && path
      ? { name: basename(path), path, isDir: true, size: 0, modified: 0, created: 0, attrs: 0x10, link: 0, ext: "", hidden: false, system: false }
      : undefined;

  return (
    <section className={`pane${isActive ? " active" : ""}${dual ? " dual" : ""}`} onMouseDown={() => useWorkspace.getState().setActivePane(pane)}>
      <Toolbar pane={pane} />
      <TabStrip pane={pane} />
      {(q || filtered || tab.searchOpen) && <SearchBar pane={pane} tab={tab} path={path} filterOnly={filterOnly} scope={scope} result={search} status={evStatus} />}
      <div className="pane-body">
        {/* keyed by folder and view, so opening a folder or switching views fades the new content in;
            Columns keeps one instance, it animates its own columns */}
        <div
          key={tab.view === "columns" ? `${tab.id}:columns` : `${tab.id}:${tab.view}:${searching ? "search" : path}`}
          className={`pane-content view-${tab.view}${slow || search?.loading ? " loading" : ""}`}
        >
          {content}
        </div>
        {showPreview && (!isVirtual(path) || searching || list || shell) && (searching || (tab.view !== "columns" && tab.view !== "gallery")) && (
          <aside className="preview-pane" style={{ width: previewWidth }}>
            <div className="preview-resize" onMouseDown={startPreviewResize} />
            <InfoPanel items={selectedItems} dirItem={dirItem} />
          </aside>
        )}
      </div>
      {(!isVirtual(path) || searching || list || shell) && (
        <StatusBar pane={pane} items={items} selected={selectedItems} path={path} loading={searching ? !!search?.loading : !!listing?.loading} hiddenCount={hiddenCount} search={searching ? search : undefined} />
      )}
    </section>
  );
}
