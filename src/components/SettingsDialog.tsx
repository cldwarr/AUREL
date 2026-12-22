import { Monitor, X } from "lucide-react";
import { useEffect, useState } from "react";
import { checkForUpdates, installUpdate, useUpdates } from "../updater";
import { api } from "../ipc/api";
import { formatSize } from "../lib/format";
import { folderPalette } from "../lib/folderColors";
import { ICON_MAX, ICON_MIN } from "../zoom";
import { useSettings, type LiquidSceneId, type Palette, type ThemeChoice, type ViewMode } from "../state/settings";
import { needsStart, useSearch } from "../state/search";
import { Select } from "./Select";
import { useSystem } from "../state/system";
import { promptDialog, reportError, useUi } from "../state/ui";

import { setLanguage, t as tr } from "../i18n";
import { Glass } from "./liquid/Glass";
import { Range, Segmented, Switch } from "./liquid/controls";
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
const SCENES: [LiquidSceneId, string][] = [
  ["silver", tr("Silver")],
  ["pearl", tr("Pearl")],
  ["mist", tr("Mist")],
  ["linen", tr("Linen")],
  ["graphite", tr("Graphite")],
  ["aurora", tr("Aurora")],
  ["ocean", tr("Ocean")],
  ["dusk", tr("Dusk")],
  ["accent", tr("Accent")],
  ["desktop", tr("Desktop")],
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
    <section>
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
    <section>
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
    <section>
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

export function SettingsDialog() {
  const open = useUi((s) => s.settingsOpen);
  const setUi = useUi((s) => s.set);
  const s = useSettings();
  const appearance = useSystem((st) => st.appearance);
  const version = useUpdates((u) => u.current);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setUi({ settingsOpen: false });
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setUi]);
  if (!open) return null;
  const liquid = s.glass && s.material === "liquid";
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && setUi({ settingsOpen: false })}>
      <div className="dialog settings" role="dialog" aria-label={tr("Settings")} data-glass-host="">
        <Glass look="dialog" />
        <div className="settings-head">
          <h2>{tr("Settings")}</h2>
          <button className="icon-btn" onClick={() => setUi({ settingsOpen: false })}>
            <X size={15} />
          </button>
        </div>
        <div className="settings-body">
          <section>
            <h3>{tr("Appearance")}</h3>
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
                  {liquid
                    ? tr("Clear glass controls that bend and light up what is behind them.")
                    : appearance && !appearance.transparency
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
                  { value: "liquid", label: "Liquid Glass" },
                  { value: "acrylic", label: tr("Transparent") },
                  { value: "mica", label: tr("Mica") },
                  { value: "solid", label: tr("Solid") },
                ]}
              />
            </div>
            {liquid && (
              <>
                <div className="set-row stack">
                  <div className="grow">{tr("Background behind the glass")}</div>
                  <div className="scene-cards">
                    {SCENES.map(([id, label]) => (
                      <button key={id} className={`theme-card${s.liquidScene === id ? " on" : ""}`} onClick={() => s.set({ liquidScene: id })} title={label}>
                        <span className="scene-art" data-scene={id}>
                          {id === "desktop" && <Monitor size={18} />}
                        </span>
                        <span className="tc-label">{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="set-row">
                  <div className="grow">
                    <div>{tr("Glass clarity")}</div>
                    <div className="muted small">{tr("Lower values frost the glass so text on it reads more easily.")}</div>
                  </div>
                  <Range label={tr("Glass clarity")} min={0} max={100} step={5} value={s.liquidClarity} onChange={(v) => s.set({ liquidClarity: v })} />
                  <span className="muted tnum" style={{ width: 44, textAlign: "right" }}>
                    {s.liquidClarity}%
                  </span>
                </div>
              </>
            )}
          </section>
          <section>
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
          <section>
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
            <Toggle checked={s.tabBar === "always"} onChange={(v) => s.set({ tabBar: v ? "always" : "auto" })} label={tr("Always show the tab bar")} hint={tr("Off: it appears with the second tab.")} />
            <div className="set-row">
              <div className="grow">{tr("Icon size")}</div>
              <Range label={tr("Icon size")} min={ICON_MIN} max={ICON_MAX} step={8} value={s.iconSize} onChange={(v) => s.set({ iconSize: v })} />
              <span className="muted tnum" style={{ width: 44, textAlign: "right" }}>
                {s.iconSize}{tr("px")}
              </span>
            </div>
            <Toggle checked={s.restoreSession} onChange={(v) => s.set({ restoreSession: v })} label={tr("Restore tabs on startup")} />
            <ThumbCacheRow />
          </section>
          <EverythingSection />
          <WindowsSection />
          <UpdatesSection />
          <div className="settings-foot">
            <button className="btn" onClick={() => s.reset()}>
              {tr("Restore Defaults")}
            </button>
            <span className="muted small">AUREL {version}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
