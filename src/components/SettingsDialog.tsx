import { X } from "lucide-react";
import { useEffect } from "react";
import { useSettings, type ThemeChoice, type ViewMode } from "../state/settings";
import { useSearch } from "../state/search";
import { useSystem } from "../state/system";
import { useUi } from "../state/ui";

const ACCENTS = ["system", "#0a84ff", "#5e5ce6", "#bf5af2", "#ff375f", "#ff9f0a", "#30d158", "#64d2ff", "#8e8e93"];

/** Search & folder sizes through Everything (voidtools). */
function EverythingSection() {
  const s = useSettings();
  const status = useSearch((x) => x.status);
  useEffect(() => {
    void useSearch.getState().refreshStatus();
  }, []);
  const state = !status?.available
    ? "Not running. Start Everything (voidtools.com) to search all drives instantly and see folder sizes."
    : !status.dbLoaded
      ? `Everything ${status.version} is building its index…`
      : `Connected to Everything ${status.version}.` +
        (status.folderSizes ? " Folder sizes are indexed." : " To see folder sizes, enable Everything → Options → Indexes → “Index folder size”.");
  return (
    <section>
      <h3>Search</h3>
      <Toggle checked={s.useEverything} onChange={(v) => s.set({ useEverything: v })} label="Use Everything for search and folder sizes" hint={state} />
    </section>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="set-row">
      <div className="grow">
        <div>{label}</div>
        {hint && <div className="muted small">{hint}</div>}
      </div>
      <button className={`switch${checked ? " on" : ""}`} role="switch" aria-checked={checked} onClick={() => onChange(!checked)}>
        <i />
      </button>
    </label>
  );
}

export function SettingsDialog() {
  const open = useUi((s) => s.settingsOpen);
  const setUi = useUi((s) => s.set);
  const s = useSettings();
  const appearance = useSystem((st) => st.appearance);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setUi({ settingsOpen: false });
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setUi]);
  if (!open) return null;
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && setUi({ settingsOpen: false })}>
      <div className="dialog settings" role="dialog" aria-label="Settings">
        <div className="settings-head">
          <h2>Settings</h2>
          <button className="icon-btn" onClick={() => setUi({ settingsOpen: false })}>
            <X size={15} />
          </button>
        </div>
        <div className="settings-body">
          <section>
            <h3>Appearance</h3>
            <div className="set-row">
              <div className="grow">Theme</div>
              <div className="segmented text">
                {(["system", "light", "dark"] as ThemeChoice[]).map((t) => (
                  <button key={t} className={`seg${s.theme === t ? " on" : ""}`} onClick={() => s.set({ theme: t })}>
                    {t[0].toUpperCase() + t.slice(1)}
                  </button>
                ))}
              </div>
            </div>
            <div className="set-row">
              <div className="grow">Accent color</div>
              <div className="swatches">
                {ACCENTS.map((a) => (
                  <button
                    key={a}
                    className={`swatch${s.accent === a ? " on" : ""}`}
                    style={{ background: a === "system" ? (appearance?.accent ?? "#0a84ff") : a }}
                    title={a === "system" ? "Windows accent" : a}
                    onClick={() => s.set({ accent: a })}
                  >
                    {a === "system" && <span className="swatch-auto">A</span>}
                  </button>
                ))}
              </div>
            </div>
            <Toggle
              checked={s.glass}
              onChange={(v) => s.set({ glass: v })}
              label="Translucent sidebar"
              hint={appearance && !appearance.transparency ? "Transparency effects are turned off in Windows settings." : "Uses Mica on Windows 11, Acrylic on Windows 10."}
            />
          </section>
          <section>
            <h3>Files</h3>
            <Toggle checked={s.showHidden} onChange={(v) => s.set({ showHidden: v })} label="Show hidden items" />
            <Toggle
              checked={s.showSystem}
              onChange={(v) => s.set({ showSystem: v })}
              label="Show protected operating system files"
              hint="Hidden system files such as desktop.ini and pagefile.sys."
            />
            <Toggle checked={s.showExtensions} onChange={(v) => s.set({ showExtensions: v })} label="Show file name extensions" />
            <Toggle checked={s.foldersFirst} onChange={(v) => s.set({ foldersFirst: v })} label="Keep folders on top" />
            <Toggle
              checked={s.confirmPermanentDelete}
              onChange={(v) => s.set({ confirmPermanentDelete: v })}
              label="Confirm permanent deletion"
              hint="Moving to the Recycle Bin never asks; it can be undone."
            />
          </section>
          <section>
            <h3>Views</h3>
            <div className="set-row">
              <div className="grow">Default view for new tabs</div>
              <select className="field select" value={s.defaultView} onChange={(e) => s.set({ defaultView: e.target.value as ViewMode })}>
                <option value="icons">Icons</option>
                <option value="list">List</option>
                <option value="details">Details</option>
                <option value="columns">Columns</option>
                <option value="gallery">Gallery</option>
              </select>
            </div>
            <div className="set-row">
              <div className="grow">Icon size</div>
              <input type="range" min={48} max={192} step={8} value={s.iconSize} onChange={(e) => s.set({ iconSize: Number(e.target.value) })} />
              <span className="muted tnum" style={{ width: 44, textAlign: "right" }}>
                {s.iconSize}px
              </span>
            </div>
            <Toggle checked={s.restoreSession} onChange={(v) => s.set({ restoreSession: v })} label="Restore tabs on startup" />
          </section>
          <EverythingSection />
          <div className="settings-foot">
            <button className="btn" onClick={() => s.reset()}>
              Restore Defaults
            </button>
            <span className="muted small">AUREL 0.1.0</span>
          </div>
        </div>
      </div>
    </div>
  );
}
