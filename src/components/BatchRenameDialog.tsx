import { AlertTriangle, ArrowRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n";
import { Glass } from "./liquid/Glass";
import { GlassBtn, Segmented } from "./liquid/controls";
import { api } from "../ipc/api";
import { computeNames, defaultRenameOptions, findRegex, type CaseKind, type RenameMode, type RenameOptions } from "../lib/batchRename";
import { parent } from "../lib/path";
import { refreshPath, useListing, type FileItem } from "../state/listing";
import { plural } from "../i18n";
import { reportError, useUi } from "../state/ui";

const OPTIONS_KEY = "aurel.batchRename.v1";
const SHOWN = 400;

function loadOptions(): RenameOptions {
  try {
    return { ...defaultRenameOptions, ...JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") };
  } catch {
    return defaultRenameOptions;
  }
}

/** Names already present in the folders of the batch (from loaded listings), to catch clashes early. */
function existingNames(items: FileItem[]): Map<string, Set<string>> {
  const dirs = new Set(items.map((i) => (parent(i.path) ?? "").toLowerCase()));
  const map = new Map<string, Set<string>>();
  for (const l of Object.values(useListing.getState().byKey)) {
    const key = l.path.toLowerCase().replace(/\\$/, "");
    if (!dirs.has(key) || map.has(key)) continue;
    map.set(key, new Set(l.items.map((i) => i.name.toLowerCase())));
  }
  return map;
}

/** Applies renames and offers Undo. Exported for the undo action and tests. */
export async function applyBatchRename(pairs: { path: string; newName: string }[], undoable = true) {
  const undo = await api.batchRename(pairs);
  for (const dir of new Set(pairs.map((p) => parent(p.path)!))) refreshPath(dir);
  if (!undoable) return;
  useUi.getState().toast(t("Renamed {items}", { items: plural(undo.length, "item") }), "success", {
    label: t("Undo"),
    run: () => void applyBatchRename(undo, false).catch((e) => reportError(e, t("Undo"))),
  });
}

export function BatchRenameDialog() {
  const items = useUi((s) => s.batchRename);
  if (!items) return null;
  return <Dialog items={items} />;
}

function Dialog({ items }: { items: FileItem[] }) {
  const close = () => useUi.getState().set({ batchRename: null });
  const [o, setO] = useState<RenameOptions>(loadOptions);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<RenameOptions>) => setO((x) => ({ ...x, ...patch }));
  useEffect(() => localStorage.setItem(OPTIONS_KEY, JSON.stringify(o)), [o]);
  useEffect(() => {
    requestAnimationFrame(() => first.current?.focus());
  }, [o.mode]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const existing = useMemo(() => existingNames(items), [items]);
  const preview = useMemo(() => computeNames(items, o, existing), [items, o, existing]);
  const regexError = o.mode === "replace" ? findRegex(o) : null;
  const changed = preview.filter((p) => p.changed);
  const errors = preview.filter((p) => p.error);
  const canRun = !busy && changed.length > 0 && errors.length === 0 && typeof regexError !== "string";

  const run = async () => {
    if (!canRun) return;
    setBusy(true);
    try {
      await applyBatchRename(changed.map((p) => ({ path: p.item.path, newName: p.newName })));
      close();
    } catch (e) {
      reportError(e, t("Rename"));
    } finally {
      setBusy(false);
    }
  };

  const modes: [RenameMode, string][] = [
    ["replace", t("Replace Text")],
    ["add", t("Add Text")],
    ["pattern", t("Pattern")],
    ["case", t("Change Case")],
  ];
  const onEnter = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Enter") void run();
  };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog batch-rename" role="dialog" aria-modal aria-label={t("Rename {items}", { items: plural(items.length, "item") })} data-glass-host="">
        <Glass look="dialog" />
        <h2>{t("Rename {items}", { items: plural(items.length, "item") })}</h2>
        <div className="br-modes">
          <Segmented text label={t("Mode")} value={o.mode} onChange={(mode) => set({ mode })} options={modes.map(([value, label]) => ({ value, label }))} />
        </div>

        <div className="br-fields">
          {o.mode === "replace" && (
            <>
              <label>
                <span>{t("Find")}</span>
                <input ref={first} className="field" value={o.find} onChange={(e) => set({ find: e.target.value })} onKeyDown={onEnter} spellCheck={false} />
              </label>
              <label>
                <span>{t("Replace with")}</span>
                <input className="field" value={o.replace} onChange={(e) => set({ replace: e.target.value })} onKeyDown={onEnter} spellCheck={false} />
              </label>
              <div className="br-checks">
                <label className="check">
                  <input type="checkbox" checked={o.matchCase} onChange={(e) => set({ matchCase: e.target.checked })} /> {t("Match case")}
                </label>
                <label className="check" title={t("JavaScript regular expressions; use $1, $2 for groups")}>
                  <input type="checkbox" checked={o.regex} onChange={(e) => set({ regex: e.target.checked })} /> {t("Regular expression")}
                </label>
              </div>
            </>
          )}
          {o.mode === "add" && (
            <>
              <label>
                <span>{t("Text")}</span>
                <input ref={first} className="field" value={o.addText} onChange={(e) => set({ addText: e.target.value })} onKeyDown={onEnter} spellCheck={false} />
              </label>
              <div className="br-checks">
                <div className="segmented text">
                  {(
                    [
                      ["before", t("Before name")],
                      ["after", t("After name")],
                    ] as const
                  ).map(([id, label]) => (
                    <button key={id} className={`seg${o.addWhere === id ? " on" : ""}`} onClick={() => set({ addWhere: id })}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
          {o.mode === "pattern" && (
            <>
              <label>
                <span>{t("Pattern")}</span>
                <input ref={first} className="field mono" value={o.pattern} onChange={(e) => set({ pattern: e.target.value })} onKeyDown={onEnter} spellCheck={false} />
              </label>
              <div className="br-tokens muted small">
                {[
                  ["{name}", t("original name")],
                  ["{n}", t("number")],
                  ["{date}", t("date modified")],
                  ["{parent}", t("folder name")],
                ].map(([tok, label]) => (
                  <button key={tok} className="token" onClick={() => set({ pattern: o.pattern + tok })} title={t("Insert")}>
                    <code>{tok}</code> {label}
                  </button>
                ))}
              </div>
              <div className="br-row">
                <label>
                  <span>{t("Start at")}</span>
                  <input className="field num" type="number" value={o.start} onChange={(e) => set({ start: Number(e.target.value) || 0 })} onKeyDown={onEnter} />
                </label>
                <label>
                  <span>{t("Step")}</span>
                  <input className="field num" type="number" min={1} value={o.step} onChange={(e) => set({ step: Math.max(1, Number(e.target.value) || 1) })} onKeyDown={onEnter} />
                </label>
                <label>
                  <span>{t("Digits")}</span>
                  <input className="field num" type="number" min={1} max={9} value={o.digits} onChange={(e) => set({ digits: Math.min(9, Math.max(1, Number(e.target.value) || 1)) })} onKeyDown={onEnter} />
                </label>
              </div>
            </>
          )}
          {o.mode === "case" && (
            <div className="br-checks">
              <div className="segmented text">
                {(
                  [
                    ["lower", t("lowercase")],
                    ["upper", t("UPPERCASE")],
                    ["title", t("Title Case")],
                    ["sentence", t("Sentence case")],
                  ] as [CaseKind, string][]
                ).map(([id, label]) => (
                  <button key={id} className={`seg${o.caseKind === id ? " on" : ""}`} onClick={() => set({ caseKind: id })}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={o.includeExt} onChange={(e) => set({ includeExt: e.target.checked })} /> {t("Change extensions too")}
          </label>
        </div>

        <div className="br-preview" role="list" aria-label={t("Preview")}>
          {preview.slice(0, SHOWN).map((p) => (
            <div key={p.item.path} role="listitem" className={`br-item${p.error ? " error" : p.changed ? " changed" : ""}`} title={p.error}>
              <span className="truncate">{p.item.name}</span>
              <ArrowRight size={12} className="muted" />
              <span className="truncate">{p.newName}</span>
              {p.error && <AlertTriangle size={13} className="warn" />}
            </div>
          ))}
          {preview.length > SHOWN && <div className="muted small br-more">{t("…and {n} more", { n: preview.length - SHOWN })}</div>}
        </div>

        <div className="dialog-actions br-actions">
          <span className="grow muted small br-summary">
            {typeof regexError === "string"
              ? regexError
              : errors.length
                ? `${errors[0].error} · ${errors[0].item.name}${errors.length > 1 ? " " + t("(+{n} more)", { n: errors.length - 1 }) : ""}`
                : t("{n} of {total} will change", { n: changed.length, total: items.length })}
          </span>
          <GlassBtn className="btn" onClick={close}>
            {t("Cancel")}
          </GlassBtn>
          <GlassBtn className="btn primary" disabled={!canRun} onClick={() => void run()}>
            {busy ? t("Renaming…") : t("Rename")}
          </GlassBtn>
        </div>
      </div>
    </div>
  );
}
