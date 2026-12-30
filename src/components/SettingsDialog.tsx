import { ArrowDownToLine, Files, Keyboard, LayoutGrid, Monitor, Navigation, Palette as Paint, Search, X } from "lucide-react";
import { FolderIcon } from "./FileIcon";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { checkForUpdates, installUpdate, useUpdates } from "../updater";
import { api } from "../ipc/api";
import { formatSize } from "../lib/format";
import { folderPalette } from "../lib/folderColors";
import { ICON_MAX, ICON_MIN } from "../zoom";
import { QUICK_OPEN_KEY, useSettings, type Palette, type ThemeChoice, type ViewMode } from "../state/settings";
import { needsStart, useSearch } from "../state/search";
import { Select } from "./Select";
import { useSystem } from "../state/system";
import { promptDialog, reportError, useUi } from "../state/ui";

import { setLanguage, t as tr } from "../i18n";
import { KeyField } from "./KeyField";
import { Range, Segmented, Switch } from "./controls";
const PALETTES: [Palette, string][] = [
  ["default", tr("Standard")],
  ["graphite", tr("Graphite")],
  ["slate", tr("Slate")],
  ["midnight", tr("Midnight")],
  ["oled", tr("Contrast")],
  ["sand", tr("Sand")],
  ["forest", tr("Forest")],
  ["lagoon", tr("Lagoon")],
  ["lavender", tr("Lavender")],
  ["rose", tr("Rose")],
];
const ACCENTS = ["system", "#0a84ff", "#5e5ce6", "#bf5af2", "#ff375f", "#ff9f0a", "#30d158", "#64d2ff", "#8e8e93"];

/** Search & folder sizes through Everything (voidtools). */
function EverythingSection() {
  const s = useSettings();
  const status = useSearch((x) => x.status);
  useEffect(() => {
    void useSearch.getState().refreshStatus();
  }, []);
  const starting = useSearch((x) => x.starting);
  const state = starting
    ? tr("Starting Everything…")
    : !status?.available
      ? status?.installed
        ? tr("Everything is installed but not running: searches are slower and folder sizes are missing.")
        : tr("Not running. Start Everything (voidtools.com) to search all drives instantly and see folder sizes.")
      : !status.dbLoaded
        ? tr("Everything {version} is building its index…", { version: status.version })
        : tr("Connected to Everything {version}.", { version: status.version }) +
          (status.folderSizes ? tr(" Folder sizes are indexed.") : tr(" To see folder sizes, enable Everything → Options → Indexes → “Index folder size”."));
  return (
    <section data-category="search">
      <h3>{tr("Search")}</h3>
      <Toggle
        checked={s.useEverything}
        onChange={(v) => {
          s.set({ useEverything: v });
          if (v && needsStart()) void useSearch.getState().startEverything();
        }}
        label={tr("Use Everything for search and folder sizes")}
        hint={state}
      />
      {needsStart(status) && !starting && (
        <div className="set-row">
          <span className="grow" />
          <button className="btn" onClick={() => void useSearch.getState().startEverything()}>
            {tr("Start Everything")}
          </button>
        </div>
      )}
      <IndexSettings />
    </section>
  );
}

/** A list of folders with remove buttons and an "Add" prompt. */
function FolderList({ title, folders, onChange }: { title: string; folders: string[]; onChange: (v: string[]) => void }) {
  const add = async () => {
    const value = await promptDialog({ title, value: "", placeholder: "C:\\Users\\…", confirmLabel: tr("Add") });
    const p = value?.trim().replace(/[\\/]+$/, "");
    if (!p) return;
    try {
      const r = await api.resolvePath(p);
      if (!r.isDir) return;
      if (!folders.some((x) => x.toLowerCase() === r.path.toLowerCase())) onChange([...folders, r.path]);
    } catch (e) {
      reportError(e);
    }
  };
  return (
    <div className="set-folders">
      <div className="set-folders-head">
        <span className="small">{title}</span>
        <button className="link small" onClick={() => void add()}>
          {tr("Add…")}
        </button>
      </div>
      {folders.map((p) => (
        <div key={p} className="set-folder">
          <span className="truncate" title={p}>
            {p}
          </span>
          <button className="icon-btn small-btn" aria-label={tr("Remove")} title={tr("Remove")} onClick={() => onChange(folders.filter((x) => x !== p))}>
            <X size={12} />
          </button>
        </div>
      ))}
      {folders.length === 0 && <div className="muted small">{tr("None")}</div>}
    </div>
  );
}

/** AUREL's own name index (used when Everything is not running). */
function IndexSettings() {
  const s = useSettings();
  const index = useSearch((x) => x.index);
  const home = useSystem((x) => x.known.home);
  useEffect(() => void useSearch.getState().refreshIndex(), []);
  const roots = index?.roots ?? (s.indexRoots.length ? s.indexRoots : home ? [home] : []);
  const excluded = index?.excluded ?? s.indexExcluded ?? [];
  const line = !s.useIndex
    ? tr("Off. Without Everything, searches read the folder on every search.")
    : index?.state === "scanning"
      ? tr("Indexing… {n} folders read", { n: (index.foldersScanned ?? 0).toLocaleString() })
      : index
        ? tr("{n} items indexed", { n: index.entries.toLocaleString() }) + (index.lastScanMs ? " · " + tr("last full scan {s} s", { s: (index.lastScanMs / 1000).toFixed(1) }) : "") + " · " + tr("kept up to date as files change")
        : "";
  return (
    <>
      <Toggle checked={s.useIndex} onChange={(v) => s.set({ useIndex: v })} label={tr("AUREL index (when Everything is not running)")} hint={line} />
      {s.useIndex && (
        <div className="set-row stack">
          <FolderList title={tr("Indexed folders")} folders={roots} onChange={(v) => s.set({ indexRoots: v })} />
          <FolderList title={tr("Excluded folders")} folders={excluded} onChange={(v) => s.set({ indexExcluded: v })} />
          <div>
            <button className="btn" disabled={index?.state === "scanning"} onClick={() => void api.indexRescan().then(() => useSearch.getState().refreshIndex())}>
              {tr("Rebuild Index")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** Opt-in Windows integration: folders, drives and Win+E open in AUREL (per user, reversible). */
function WindowsSection() {
  const s = useSettings();
  const [isDefault, setIsDefault] = useState<boolean | null>(null);
  useEffect(() => {
    void api.defaultManagerStatus().then(setIsDefault).catch(() => setIsDefault(false));
  }, []);
  const toggle = async (v: boolean) => {
    try {
      setIsDefault(await api.setDefaultManager(v, tr("Open in AUREL")));
    } catch (e) {
      reportError(e, tr("Windows integration"));
    }
  };
  return (
    <section data-category="windows">
      <h3>{tr("Windows")}</h3>
      <Toggle
        checked={!!isDefault}
        onChange={(v) => void toggle(v)}
        label={tr("Open folders in AUREL instead of File Explorer")}
        hint={tr("Folders, drives and Win+E open in AUREL. Only for your account; turning it off (or uninstalling AUREL) gives them back to File Explorer.")}
      />
      <Toggle checked={s.trackRecent} onChange={(v) => s.set({ trackRecent: v })} label={tr("Remember recently opened files and folders")} hint={tr("Shown under Recent in the sidebar.")} />
    </section>
  );
}

function UpdatesSection() {
  const s = useSettings();
  const u = useUpdates();
  const busy = u.status === "checking" || u.status === "downloading" || u.status === "installing";
  const line =
    u.status === "checking"
      ? tr("Checking…")
      : u.status === "available"
        ? tr("Version {version} is available.", { version: u.latest ?? "" })
        : u.status === "downloading"
          ? u.progress === null
            ? tr("Downloading…")
            : tr("Downloading… {percent}%", { percent: Math.round(u.progress * 100) })
          : u.status === "installing"
            ? tr("Installing…")
            : u.status === "upToDate"
              ? tr("You have the latest version.")
              : u.status === "error"
                ? tr("Couldn't check for updates: {error}", { error: u.error ?? "" })
                : tr("Updates come from the releases on GitHub.");
  return (
    <section data-category="updates">
      <h3>{tr("Updates")}</h3>
      <div className="set-row">
        <div className="grow">
          <div>{tr("AUREL {version}", { version: u.current })}</div>
          <div className="muted small">{line}</div>
          {u.status === "available" && u.notes && <div className="muted small update-notes">{u.notes}</div>}
        </div>
        {u.status === "available" || u.status === "downloading" || u.status === "installing" ? (
          <button className="btn primary" disabled={busy} onClick={() => void installUpdate()}>
            {tr("Update and Restart")}
          </button>
        ) : (
          <button className="btn" disabled={busy} onClick={() => void checkForUpdates(true)}>
            {tr("Check Now")}
          </button>
        )}
      </div>
      <Toggle checked={s.autoUpdate} onChange={(v) => s.set({ autoUpdate: v })} label={tr("Check for updates automatically")} hint={tr("At start and every 6 hours. Updates are only installed when you say so.")} />
    </section>
  );
}

function ThumbCacheRow() {
  const [size, setSize] = useState<number | null>(null);
  useEffect(() => {
    api.thumbCacheSize().then(setSize, () => setSize(null));
  }, []);
  return (
    <div className="set-row">
      <div className="grow">
        <div>{tr("Thumbnail cache")}</div>
        <div className="muted small">{tr("Kept on disk so thumbnails appear instantly after a restart.")}</div>
      </div>
      <span className="muted tnum">{size === null ? "—" : formatSize(size)}</span>
      <button className="btn" disabled={!size} onClick={() => api.thumbCacheClear().then(() => setSize(0), () => undefined)}>
        {tr("Clear")}
      </button>
    </div>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="set-row">
      <div className="grow">
        <div>{label}</div>
        {hint && <div className="muted small">{hint}</div>}
      </div>
      <Switch checked={checked} onChange={onChange} label={label} />
    </label>
  );
}

const setQuickOpenKey = (quickOpenKey: string) => useSettings.getState().set({ quickOpenKey });

const categories = [
  ["appearance", "Appearance", Paint], ["files", "Files", Files], ["views", "Views", LayoutGrid],
  ["navigation", "Navigation", Navigation], ["keys", "Keyboard shortcuts", Keyboard],
  ["search", "Search", Search], ["windows", "Windows", Monitor], ["updates", "Updates", ArrowDownToLine],
] as const;

export function SettingsDialog() {
  const [page, setPage] = useState("appearance");
  const [query, setQuery] = useState("");
  const body = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const term = query.trim().toLocaleLowerCase();
  const open = useUi((s) => s.settingsOpen);
  const setUi = useUi((s) => s.set);
  const s = useSettings();
  const appearance = useSystem((st) => st.appearance);
  const version = useUpdates((u) => u.current);
  useLayoutEffect(() => {
    const panel = body.current;
    if (!panel) return;
    // Search the actual localized values, including conditional options and hints.
    const filter = () => {
      let matches = 0;
      for (const section of panel.querySelectorAll("section")) {
        const heading = section.querySelector("h3")!.textContent!.toLocaleLowerCase();
        const all = !term || heading.includes(term);
        let hit = false;
        for (const row of section.querySelectorAll<HTMLElement>(".set-row")) {
          row.hidden = !all && !row.textContent?.toLocaleLowerCase().includes(term);
          if (!row.hidden) hit = true;
        }
        section.hidden = term ? !hit : section.dataset.category !== page;
        if (!section.hidden) matches++;
      }
      panel.classList.toggle("no-results", !matches);
    };
    filter();
    panel.scrollTop = 0;
    const observer = new MutationObserver(filter);
    observer.observe(panel, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [term, page, open]);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    search.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || useUi.getState().menu) return;
      if (search.current?.value) setQuery("");
      else setUi({ settingsOpen: false });
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); if (previous instanceof HTMLElement) previous.focus(); };
  }, [open, setUi]);
  if (!open) return null;
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && setUi({ settingsOpen: false })}>
      <div className="dialog settings" role="dialog" aria-modal aria-label={tr("Settings")}>
        <div className="settings-head">
          <h2>{tr("Settings")}</h2>
          <label className="settings-search">
            <Search size={15} />
            <input ref={search} type="search" value={query} onChange={e => setQuery(e.target.value)}
              placeholder={tr("Search settings")} aria-label={tr("Search settings")} />
          </label>
          <button className="icon-btn" aria-label={tr("Close")} onClick={() => setUi({ settingsOpen: false })}>
            <X size={15} />
          </button>
        </div>
        <div className="settings-layout">
          <nav className="settings-nav" aria-label={tr("Settings")}>
            {categories.map(([id, title, Icon]) => (
              <button key={id} aria-current={!term && page === id ? "page" : undefined}
                onClick={() => { setQuery(""); setPage(id); }}>
                <Icon size={16} strokeWidth={1.7} />{tr(title)}
              </button>
            ))}
          </nav>
          <div className="settings-body" ref={body}>
          <div className="settings-none muted" role="status">{tr("No settings found")}</div>
          <section data-category="appearance">
            <h3>{tr("Appearance")}</h3>
            <div className="appearance-sample" hidden={!!term} aria-hidden>
              <span><FolderIcon size={24} glyph="documents" />{tr("Documents")}</span>
              <span><FolderIcon size={24} glyph="downloads" />{tr("Downloads")}</span>
            </div>
            <div className="set-row">
              <div className="grow">{tr("Language")}</div>
              <Segmented
                text
                label={tr("Language")}
                value={s.language ?? "system"}
                onChange={setLanguage}
                options={[
                  { value: "system", label: tr("Like Windows") },
                  { value: "en", label: "English" },
                  { value: "ru", label: "Русский" },
                ]}
              />
            </div>
            <div className="set-row">
              <div className="grow">{tr("Theme")}</div>
              <Segmented
                text
                label={tr("Theme")}
                value={s.theme}
                onChange={(theme: ThemeChoice) => s.set({ theme })}
                options={[
                  { value: "system", label: tr("Like Windows") },
                  { value: "light", label: tr("Light") },
                  { value: "dark", label: tr("Dark") },
                ]}
              />
            </div>
            <div className="set-row stack">
              <div className="grow">{tr("Color scheme")}</div>
              <div className="theme-cards">
                {PALETTES.map(([id, label]) => (
                  <button key={id} className={`theme-card${s.palette === id ? " on" : ""}`} onClick={() => s.set({ palette: id })} title={label}>
                    {/* the card carries the palette and mode itself, so it previews the real colours */}
                    <span className="tc-art" data-palette={id} data-theme={document.documentElement.dataset.theme}>
                      <span className="tc-side">
                        <i />
                        <i />
                        <i />
                      </span>
                      <span className="tc-main">
                        <i className="tc-accent" />
                        <i />
                        <i />
                      </span>
                    </span>
                    <span className="tc-label">{label}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="set-row">
              <div className="grow">{tr("Accent color")}</div>
              <div className="swatches">
                {ACCENTS.map((a) => (
                  <button
                    key={a}
                    className={`swatch${s.accent === a ? " on" : ""}`}
                    style={{ background: a === "system" ? (appearance?.accent ?? "#0a84ff") : a }}
                    title={a === "system" ? tr("Windows accent") : a}
                    onClick={() => s.set({ accent: a })}
                  >
                    {a === "system" && <span className="swatch-auto">A</span>}
                  </button>
                ))}
              </div>
            </div>
            <div className="set-row">
              <div className="grow">
                <div>{tr("Folder colour")}</div>
                <div className="muted small">{tr("Single folders: right-click → Folder Colour.")}</div>
              </div>
              <div className="swatches">
                <button className={`swatch${s.folderColor === "accent" ? " on" : ""}`} style={{ background: "var(--accent)" }} title={tr("Same as accent")} onClick={() => s.set({ folderColor: "accent" })}>
                  <span className="swatch-auto">A</span>
                </button>
                {folderPalette.map((c) => (
                  <button key={c.value} className={`swatch${s.folderColor === c.value ? " on" : ""}`} style={{ background: c.value }} title={c.label} onClick={() => s.set({ folderColor: c.value })} />
                ))}
                <label className={`swatch custom${s.folderColor !== "accent" && !folderPalette.some((c) => c.value === s.folderColor) ? " on" : ""}`} title={tr("Custom colour…")}>
                  <input type="color" value={s.folderColor.startsWith("#") ? s.folderColor : "#f5b83d"} onChange={(e) => s.set({ folderColor: e.target.value })} />
                </label>
              </div>
            </div>
            <div className="set-row">
              <div className="grow">{tr("Sidebar icons")}</div>
              <Segmented
                text
                label={tr("Sidebar icons")}
                value={s.sidebarIcons}
                onChange={(sidebarIcons) => s.set({ sidebarIcons })}
                options={[
                  { value: "accent", label: tr("One colour") },
                  { value: "color", label: tr("Coloured") },
                ]}
              />
            </div>
            <div className="set-row">
              <div className="grow">
                <div>{tr("Window material")}</div>
                <div className="muted small">
                  {appearance && !appearance.transparency
                      ? tr("Transparency effects are turned off in Windows settings.")
                      : tr("Transparent shows the windows behind AUREL; Mica tints with the wallpaper.")}
                </div>
              </div>
              <Segmented
                text
                label={tr("Window material")}
                value={s.glass ? s.material : "solid"}
                onChange={(id) => s.set(id === "solid" ? { glass: false } : { glass: true, material: id })}
                options={[
                  { value: "mica", label: tr("Mica") },
                  { value: "acrylic", label: tr("Transparent") },
                  { value: "solid", label: tr("Solid") },
                ]}
              />
            </div>
          </section>
          <section data-category="files">
            <h3>{tr("Files")}</h3>
            <Toggle checked={s.showHidden} onChange={(v) => s.set({ showHidden: v })} label={tr("Show hidden items")} />
            <Toggle
              checked={s.showSystem}
              onChange={(v) => s.set({ showSystem: v })}
              label={tr("Show protected operating system files")}
              hint={tr("Hidden system files such as desktop.ini and pagefile.sys.")}
            />
            <Toggle checked={s.showExtensions} onChange={(v) => s.set({ showExtensions: v })} label={tr("Show file name extensions")} />
            <Toggle checked={s.foldersFirst} onChange={(v) => s.set({ foldersFirst: v })} label={tr("Keep folders on top")} />
            <Toggle checked={s.openZipAsFolder} onChange={(v) => s.set({ openZipAsFolder: v })} label={tr("Open ZIP archives like folders")} />
            <Toggle
              checked={s.confirmPermanentDelete}
              onChange={(v) => s.set({ confirmPermanentDelete: v })}
              label={tr("Confirm permanent deletion")}
              hint={tr("Moving to the Recycle Bin never asks; it can be undone.")}
            />
          </section>
          <section data-category="views">
            <h3>{tr("Views")}</h3>
            <div className="set-row">
              <div className="grow">{tr("Default view for new tabs")}</div>
              <Select<ViewMode>
                className="field"
                label={tr("Default view for new tabs")}
                value={s.defaultView}
                onChange={(defaultView) => s.set({ defaultView })}
                options={[
                  ["icons", tr("Icons")],
                  ["details", tr("List")],
                  ["columns", tr("Columns")],
                  ["gallery", tr("Gallery")],
                  ["list", tr("Compact List")],
                ]}
              />
            </div>
            <div className="set-row">
              <div className="grow">{tr("Icon size")}</div>
              <Range label={tr("Icon size")} min={ICON_MIN} max={ICON_MAX} step={8} value={s.iconSize} onChange={(v) => s.set({ iconSize: v })} />
              <span className="muted tnum" style={{ width: 44, textAlign: "right" }}>
                {s.iconSize}{tr("px")}
              </span>
            </div>
            <ThumbCacheRow />
          </section>
          <section data-category="navigation">
            <h3>{tr("Navigation")}</h3>
            <Toggle checked={s.topAddress} onChange={v => s.set({ topAddress: v })} label={tr("Show full path in toolbar")} />
            <Toggle checked={s.tabBar === "always"} onChange={(v) => s.set({ tabBar: v ? "always" : "auto" })} label={tr("Always show the tab bar")} hint={tr("Off: it appears with the second tab.")} />
            <Toggle checked={s.restoreSession} onChange={(v) => s.set({ restoreSession: v })} label={tr("Restore tabs on startup")} />
          </section>
          <section data-category="keys">
            <h3>{tr("Keyboard shortcuts")}</h3>
            <div className="set-row">
              <div className="grow">
                <div>{tr("Quick open")}</div>
                <div className="muted small">{tr("One field for folders, files and commands. Click the keys and press others.")}</div>
              </div>
              <KeyField label={tr("Quick open")} value={s.quickOpenKey} standard={QUICK_OPEN_KEY} onChange={setQuickOpenKey} />
            </div>
            <Toggle checked={s.quickOpenGlobal} onChange={(v) => s.set({ quickOpenGlobal: v })} label={tr("Works in other programs too")} hint={tr("While AUREL is running, these keys bring it to the front. Other programs no longer get them.")} />
            {[[tr("Folder path"), "Ctrl+L"], [tr("New Tab"), "Ctrl+T"], [tr("Preview pane"), "Alt+P"], [tr("Dual pane"), "Ctrl+Shift+D"]].map(([label, keys]) =>
              <div className="set-row" key={keys}><span className="grow">{label}</span><kbd>{keys}</kbd></div>)}
          </section>
          <EverythingSection />
          <WindowsSection />
          <UpdatesSection />
          </div>
        </div>
        <div className="settings-foot">
            <button className="btn" onClick={() => s.reset()}>
              {tr("Restore Defaults")}
            </button>
            <span className="muted small">AUREL {version}</span>
        </div>
      </div>
    </div>
  );
}
