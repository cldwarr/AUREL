import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../ipc/api";
import type { ConflictChoice, ErrorChoice } from "../ipc/types";
import { formatDate, formatSize } from "../lib/format";
import { extOf, parent } from "../lib/path";
import { useTransfers } from "../state/transfers";
import { useUi } from "../state/ui";
import { iconUrl, previewUrl } from "./FileIcon";

function Modal({ children, onClose, className = "" }: { children: React.ReactNode; onClose?: () => void; className?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && onClose) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`dialog ${className}`} role="dialog" aria-modal onMouseDown={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog() {
  const c = useUi((s) => s.confirm);
  const set = useUi((s) => s.set);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (c) requestAnimationFrame(() => btn.current?.focus());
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
        <button className="btn" onClick={() => done(false)}>
          Cancel
        </button>
        <button ref={btn} className={`btn ${c.danger ? "danger-solid" : "primary"}`} onClick={() => done(true)} onKeyDown={(e) => e.key === "Enter" && done(true)}>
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
        <button className="btn" onClick={() => done(null)}>
          Cancel
        </button>
        <button className="btn primary" onClick={() => done(value)}>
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
        {formatDate(modified)} {newer && <span className="pill">Newer</span>}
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
        <h2>“{c.name}” already exists</h2>
        <p className="muted">The destination already contains an item with this name. What should AUREL do?</p>
        <div className="cmp">
          <Side label="Item being copied" path={c.source} size={c.source_size} modified={c.source_modified} newer={c.source_modified > c.target_modified} />
          <div className="cmp-vs">→</div>
          <Side label="Existing item" path={c.target} size={c.target_size} modified={c.target_modified} newer={c.target_modified > c.source_modified} />
        </div>
        <label className="check">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          Apply to all conflicts{remaining > 1 ? ` (${remaining - 1} more waiting)` : ""}
        </label>
        <div className="dialog-actions">
          <button className="btn" onClick={() => answer("skip")}>
            Skip
          </button>
          <button className="btn" onClick={() => answer("replaceIfNewer")}>
            Replace if Newer
          </button>
          <button className="btn danger" onClick={() => answer("replace")}>
            Replace
          </button>
          {/* the default (Enter) action never destroys data */}
          <button className="btn primary" autoFocus onClick={() => answer("keepBoth")}>
            Keep Both
          </button>
        </div>
      </Modal>
    );
  }

  const answer = (choice: ErrorChoice) => {
    answered(q.id);
    void api.transferAnswer(q.id, choice);
  };
  return (
    <Modal onClose={() => answer("skip")}>
      <div className="dialog-icon">
        <AlertTriangle size={30} className="warn" />
      </div>
      <h2>{q.data.kind === "Busy" ? "The item is in use" : q.data.kind === "PermissionDenied" ? "Permission required" : "Couldn't complete the operation"}</h2>
      <p className="muted">{q.data.message}</p>
      {q.data.path && <p className="mono small truncate">{q.data.path}</p>}
      <div className="dialog-actions">
        <button className="btn" onClick={() => answer("abort")}>
          Stop
        </button>
        <button className="btn" onClick={() => answer("skipAll")}>
          Skip All
        </button>
        <button className="btn" onClick={() => answer("skip")}>
          Skip
        </button>
        <button className="btn primary" onClick={() => answer("retry")}>
          Try Again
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
          <button className="toast-close" onClick={() => dismiss(t.id)} aria-label="Dismiss">
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
