import { AlertTriangle, CheckCircle2, Copy, Info, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../ipc/api";
import type { ConflictChoice, ErrorChoice } from "../ipc/types";
import { formatDate, formatSize } from "../lib/format";
import { extOf, parent } from "../lib/path";
import { elevatedRetryFor, useTransfers } from "../state/transfers";
import { refreshPath } from "../state/listing";
import { reportError } from "../state/ui";
import { useUi } from "../state/ui";
import { iconUrl, previewUrl } from "./FileIcon";

import { t as tr, trError } from "../i18n";
function Modal({ children, onClose, className = "" }: { children: React.ReactNode; onClose?: () => void; className?: string }) {
  useLayoutEffect(() => {
    const previous = document.activeElement;
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && onClose) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="scrim modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`dialog ${className}`} role="dialog" aria-modal onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-scroll">{children}</div>
      </div>
    </div>
  );
}

export function ConfirmDialog() {
  const c = useUi((s) => s.confirm);
  const set = useUi((s) => s.set);
  const btn = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (c) btn.current?.focus();
  }, [c]);
  if (!c) return null;
  const done = (ok: boolean) => {
    set({ confirm: null });
    c.resolve(ok);
  };
  return (
    <Modal onClose={() => done(false)}>
      <div className="dialog-icon">{c.danger ? <AlertTriangle size={30} className="warn" /> : <Info size={30} />}</div>
      <h2>{c.title}</h2>
      <p className="muted">{c.message}</p>
      <div className="dialog-actions">
        <button type="button" ref={c.danger ? btn : undefined} className="btn" onClick={() => done(false)}>
          {tr("Cancel")}
        </button>
        <button type="button" ref={c.danger ? undefined : btn} className={`btn ${c.danger ? "danger-solid" : "primary"}`} onClick={() => done(true)}>
          {c.confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function PromptDialog() {
  const p = useUi((s) => s.prompt);
  const set = useUi((s) => s.set);
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (p) {
      setValue(p.value);
      requestAnimationFrame(() => input.current?.select());
    }
  }, [p]);
  if (!p) return null;
  const done = (v: string | null) => {
    set({ prompt: null });
    p.resolve(v && v.trim() ? v.trim() : null);
  };
  return (
    <Modal onClose={() => done(null)} className="narrow">
      <h2>{p.title}</h2>
      {p.message && <p className="muted small">{p.message}</p>}
      <input
        ref={input}
        className="field"
        value={value}
        placeholder={p.placeholder}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") done(value);
          if (e.key === "Escape") done(null);
        }}
      />
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={() => done(null)}>
          {tr("Cancel")}
        </button>
        <button type="button" className="btn primary" onClick={() => done(value)}>
          {p.confirmLabel ?? "OK"}
        </button>
      </div>
    </Modal>
  );
}

function Side({ label, path, size, modified, newer }: { label: string; path: string; size: number; modified: number; newer: boolean }) {
  const [thumbOk, setThumbOk] = useState(true);
  const item = { path, ext: extOf(path), isDir: false, modified };
  return (
    <div className="cmp-side">
      <div className="cmp-art">
        {thumbOk ? <img src={previewUrl(item, 96, "best")} onError={() => setThumbOk(false)} alt="" /> : <img src={iconUrl(item, 48)} alt="" />}
      </div>
      <div className="cmp-label">{label}</div>
      <div className="muted tnum">{formatSize(size)}</div>
      <div className="muted tnum">
        {formatDate(modified)} {newer && <span className="pill">{tr("Newer")}</span>}
      </div>
      <div className="muted truncate small" title={path}>
        {parent(path)}
      </div>
    </div>
  );
}

/** Conflict resolution + transfer error questions, one at a time. */
export function TransferQuestions() {
  const q = useTransfers((s) => s.questions[0]);
  const answered = useTransfers((s) => s.answered);
  const remaining = useTransfers((s) => s.questions.length);
  const [all, setAll] = useState(false);
  useEffect(() => setAll(false), [q?.id]);
  if (!q) return null;

  if (q.kind === "conflict") {
    const c = q.data;
    const answer = (choice: ConflictChoice) => {
      answered(q.id);
      void api.transferAnswer(q.id, { choice, applyToAll: all });
    };
    return (
      <Modal className="wide" onClose={() => answer("skip")}>
        <h2>{tr("“{name}” already exists", { name: c.name })}</h2>
        <p className="muted">{tr("The destination already contains an item with this name. What should AUREL do?")}</p>
        <div className="cmp">
          <Side label={tr("Item being copied")} path={c.source} size={c.source_size} modified={c.source_modified} newer={c.source_modified > c.target_modified} />
          <div className="cmp-vs">→</div>
          <Side label={tr("Existing item")} path={c.target} size={c.target_size} modified={c.target_modified} newer={c.target_modified > c.source_modified} />
        </div>
        <label className="check">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          {tr("Apply to all conflicts")}{remaining > 1 ? " " + tr("({n} more waiting)", { n: remaining - 1 }) : ""}
        </label>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => answer("skip")}>
            {tr("Skip")}
          </button>
          <button type="button" className="btn" onClick={() => answer("replaceIfNewer")}>
            {tr("Replace if Newer")}
          </button>
          <button type="button" className="btn danger" onClick={() => answer("replace")}>
            {tr("Replace")}
          </button>
          {/* the default (Enter) action never destroys data */}
          <button type="button" className="btn primary" autoFocus onClick={() => answer("keepBoth")}>
            {tr("Keep Both")}
          </button>
        </div>
      </Modal>
    );
  }

  const answer = (choice: ErrorChoice) => {
    answered(q.id);
    void api.transferAnswer(q.id, choice);
  };
  const elevated = q.data.kind === "PermissionDenied" && q.data.path ? elevatedRetryFor(q.job, q.data.path) : null;
  return (
    <Modal onClose={() => answer("skip")}>
      <div className="dialog-icon">
        <AlertTriangle size={30} className="warn" />
      </div>
      <h2>{q.data.kind === "Busy" ? tr("The item is in use") : q.data.kind === "PermissionDenied" ? tr("Permission required") : tr("Couldn't complete the operation")}</h2>
      <p className="muted">{trError(q.data.message)}</p>
      {q.data.path && <p className="mono small truncate">{q.data.path}</p>}
      <div className="dialog-actions">
        {elevated && (
          <button type="button"
            className="btn"
            onClick={() => {
              // skip it here; Windows' copy engine redoes this one item with administrator rights
              answer("skip");
              api
                .elevatedOp(elevated.op, [elevated.src], elevated.destDir)
                .then(() => refreshPath(elevated.destDir), (e) => reportError(e, tr("Retry as Administrator")));
            }}
          >
            {tr("Retry as Administrator")}
          </button>
        )}
        <button type="button" className="btn" onClick={() => answer("abort")}>
          {tr("Stop")}
        </button>
        <button type="button" className="btn" onClick={() => answer("skipAll")}>
          {tr("Skip All")}
        </button>
        <button type="button" className="btn" onClick={() => answer("skip")}>
          {tr("Skip")}
        </button>
        <button type="button" className="btn primary" onClick={() => answer("retry")}>
          {tr("Try Again")}
        </button>
      </div>
    </Modal>
  );
}

export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  const dismiss = useUi((s) => s.dismissToast);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`}>
          {t.tone === "error" ? <AlertTriangle size={15} /> : t.tone === "success" ? <CheckCircle2 size={15} /> : null}
          <span className="toast-msg">{t.message}</span>
          {t.tone === "error" && (
            <button className="toast-close" title={tr("Copy error")} aria-label={tr("Copy error")}
              onClick={() => void api.clipboardText(t.message).then(() => useUi.getState().toast(tr("Copied"))).catch(() => useUi.getState().toast(tr("Could not set clipboard text")))}>
              <Copy size={14} />
            </button>
          )}
          {t.action && (
            <button
              className="toast-action"
              onClick={() => {
                dismiss(t.id);
                t.action!.run();
              }}
            >
              {t.action.label}
            </button>
          )}
          <button className="toast-close" onClick={() => dismiss(t.id)} aria-label={tr("Dismiss")}>
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
