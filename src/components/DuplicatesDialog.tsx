import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useState } from "react";
import { plural, t } from "../i18n";
import { Glass } from "./liquid/Glass";
import { GlassBtn } from "./liquid/controls";
import { api, nextJobId } from "../ipc/api";
import type { DupGroup, DupProgress } from "../ipc/types";
import { formatDate, formatSize } from "../lib/format";
import { basename, parent } from "../lib/path";
import { refreshPath } from "../state/listing";
import { confirmDialog, reportError, useUi } from "../state/ui";
import { navigate } from "../actions";
import { useSelection } from "../state/selection";
import { useWorkspace } from "../state/workspace";

const MIN_SIZES = [
  [1, "Any size"],
  [100 * 1024, "100 KB"],
  [1024 * 1024, "1 MB"],
  [10 * 1024 * 1024, "10 MB"],
] as const;

type Keep = "oldest" | "newest" | "shortest";

/** Which copy of a group stays when "Select All but One" picks the others. */
function keeper(g: DupGroup, rule: Keep) {
  const by = [...g.files];
  if (rule === "oldest") by.sort((a, b) => a.modified - b.modified);
  else if (rule === "newest") by.sort((a, b) => b.modified - a.modified);
  else by.sort((a, b) => a.path.length - b.path.length);
  return by[0].path;
}

export function DuplicatesDialog() {
  const roots = useUi((s) => s.duplicates);
  return roots ? <Dialog roots={roots} /> : null;
}

function Dialog({ roots }: { roots: string[] }) {
  const close = () => useUi.getState().set({ duplicates: null });
  const [minSize, setMinSize] = useState<number>(1024 * 1024);
  const [job, setJob] = useState<number | null>(null);
  const [progress, setProgress] = useState<DupProgress | null>(null);
  const [groups, setGroups] = useState<DupGroup[] | null>(null);
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [keep, setKeep] = useState<Keep>("oldest");
  const [busy, setBusy] = useState(false);

  const start = async () => {
    const id = nextJobId();
    setJob(id);
    setGroups(null);
    setMarked(new Set());
    setProgress(null);
    const off = await listen<{ job: number; progress: DupProgress }>("dup-progress", (e) => e.payload.job === id && setProgress(e.payload.progress));
    try {
      setGroups(await api.findDuplicates(roots, minSize, id));
    } catch (e) {
      if ((e as { kind?: string })?.kind !== "Cancelled") reportError(e, t("Find Duplicates"));
    } finally {
      off();
      setJob(null);
    }
  };

  useEffect(() => {
    void start();
    // the search stops when the dialog closes
    return () => void (job !== null && api.cancelJob(job));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        if (job !== null) void api.cancelJob(job);
        close();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const wasted = useMemo(() => (groups ?? []).reduce((n, g) => n + g.size * (g.files.length - 1), 0), [groups]);
  const markedBytes = useMemo(() => (groups ?? []).reduce((n, g) => n + g.size * g.files.filter((f) => marked.has(f.path)).length, 0), [groups, marked]);
  // a group must keep at least one copy
  const fullGroups = (groups ?? []).filter((g) => g.files.every((f) => marked.has(f.path)));

  const toggle = (p: string) =>
    setMarked((m) => {
      const n = new Set(m);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });
  const markAllButOne = () => setMarked(new Set((groups ?? []).flatMap((g) => g.files.map((f) => f.path).filter((p) => p !== keeper(g, keep)))));

  const reveal = (path: string) => {
    const dir = parent(path);
    if (!dir) return;
    navigate(dir);
    const tab = useWorkspace.getState();
    const pane = tab.panes[tab.activePane];
    window.setTimeout(() => useSelection.getState().setMany(pane.active, [path], path), 300);
    close();
  };

  const recycle = async () => {
    const paths = [...marked];
    if (!paths.length || fullGroups.length) return;
    const ok = await confirmDialog({
      title: t("Move {items} to the Recycle Bin?", { items: plural(paths.length, "item") }),
      message: t("One copy of every group stays. You can restore the others from the Recycle Bin."),
      danger: true,
      confirmLabel: t("Move to Recycle Bin"),
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.recycle(paths);
      for (const d of new Set(paths.map((p) => parent(p)!))) refreshPath(d);
      const gone = new Set(paths);
      setGroups((gs) => (gs ?? []).map((g) => ({ ...g, files: g.files.filter((f) => !gone.has(f.path)) })).filter((g) => g.files.length > 1));
      setMarked(new Set());
      useUi.getState().toast(t("Moved {items} to the Recycle Bin", { items: plural(paths.length, "item") }), "success");
    } catch (e) {
      reportError(e, t("Move to Recycle Bin"));
    } finally {
      setBusy(false);
    }
  };

  const status =
    job !== null
      ? progress?.phase === "compare"
        ? t("Comparing {n} of {total} candidates…", { n: progress.hashed, total: progress.toHash })
        : t("Scanning… {n} files", { n: progress?.files ?? 0 })
      : groups
        ? groups.length
          ? t("{groups} groups · {size} can be freed", { groups: groups.length, size: formatSize(wasted) })
          : t("No duplicates found")
        : "";

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog duplicates" role="dialog" aria-modal aria-label={t("Find Duplicates")} data-glass-host="">
        <Glass look="dialog" />
        <h2>{t("Find Duplicates")}</h2>
        <p className="muted small truncate" title={roots.join("\n")}>
          {roots.length === 1 ? roots[0] : t("{n} folders", { n: roots.length })}
        </p>
        <div className="dup-bar">
          <label>
            {t("Minimum size")}{" "}
            <select className="field" value={minSize} onChange={(e) => setMinSize(Number(e.target.value))} disabled={job !== null}>
              {MIN_SIZES.map(([v, l]) => (
                <option key={v} value={v}>
                  {v === 1 ? t(l) : l}
                </option>
              ))}
            </select>
          </label>
          {job !== null ? (
            <button className="btn" onClick={() => void api.cancelJob(job)}>
              {t("Stop")}
            </button>
          ) : (
            <button className="btn" onClick={() => void start()}>
              {t("Search Again")}
            </button>
          )}
          <span className="grow" />
          <label>
            {t("Keep")}{" "}
            <select className="field" value={keep} onChange={(e) => setKeep(e.target.value as Keep)}>
              <option value="oldest">{t("the oldest copy")}</option>
              <option value="newest">{t("the newest copy")}</option>
              <option value="shortest">{t("the shortest path")}</option>
            </select>
          </label>
          <button className="btn" disabled={!groups?.length} onClick={markAllButOne}>
            {t("Select All but One")}
          </button>
        </div>
        <div className="dup-list" role="list">
          {job !== null && <div className="dup-progress"><i style={{ width: progress?.toHash ? `${(progress.hashed / progress.toHash) * 100}%` : "8%" }} /></div>}
          {(groups ?? []).slice(0, 500).map((g) => (
            <div key={g.hash + g.size} className="dup-group" role="listitem">
              <div className="dup-head">
                <span className="truncate">{basename(g.files[0].path)}</span>
                <span className="muted small">
                  {t("{n} copies", { n: g.files.length })} · {formatSize(g.size)}
                </span>
              </div>
              {g.files.map((f) => (
                <label key={f.path} className={`dup-file${marked.has(f.path) ? " on" : ""}`}>
                  <input type="checkbox" checked={marked.has(f.path)} onChange={() => toggle(f.path)} />
                  <span className="truncate grow" title={f.path}>
                    <span className="muted">{parent(f.path)}\</span>
                    {basename(f.path)}
                  </span>
                  <span className="muted small">{formatDate(f.modified)}</span>
                  <button className="link small" onClick={(e) => (e.preventDefault(), reveal(f.path))}>
                    {t("Show")}
                  </button>
                </label>
              ))}
            </div>
          ))}
        </div>
        <div className="dialog-actions">
          <span className="grow muted small dup-status">
            {fullGroups.length ? t("Leave at least one copy in every group") : marked.size ? t("{items} selected · {size}", { items: plural(marked.size, "item"), size: formatSize(markedBytes) }) : status}
          </span>
          <GlassBtn className="btn" onClick={close}>
            {t("Close")}
          </GlassBtn>
          <GlassBtn className="btn danger-solid" disabled={busy || !marked.size || fullGroups.length > 0} onClick={() => void recycle()}>
            {t("Move to Recycle Bin")}
          </GlassBtn>
        </div>
      </div>
    </div>
  );
}
