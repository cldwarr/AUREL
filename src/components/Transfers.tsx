import { useShallow } from "zustand/react/shallow";
import { ArrowDownUp, Pause, Play, X } from "lucide-react";
import { api } from "../ipc/api";
import { formatDuration, formatSize, formatSpeed, plural } from "../lib/format";
import { basename } from "../lib/path";
import { useTransfers, type Job } from "../state/transfers";
import { useUi } from "../state/ui";

import { t } from "../i18n";
function JobRow({ job }: { job: Job }) {
  const p = job.progress;
  const frac = p && p.bytesTotal > 0 ? p.bytesDone / p.bytesTotal : p && p.itemsTotal > 0 ? p.itemsDone / p.itemsTotal : 0;
  const paused = job.paused || p?.phase === "paused";
  return (
    <div className="job">
      <div className="job-head">
        <div className="grow">
          <div className="job-title truncate">
            {t(job.op === "move" ? "Moving {items} to “{dest}”" : "Copying {items} to “{dest}”", { items: plural(job.count, "item"), dest: basename(job.dest) })}
          </div>
          <div className="job-sub muted tnum truncate">
            {!p || p.phase === "preparing"
              ? t("Preparing…")
              : paused
                ? t("Paused — {done} of {total}", { done: formatSize(p.bytesDone), total: formatSize(p.bytesTotal) })
                : `${t("{done} of {total}", { done: formatSize(p.bytesDone), total: formatSize(p.bytesTotal) })} · ${formatSpeed(p.bytesPerSec)} · ${formatDuration(p.etaSecs)}`}
          </div>
        </div>
        <button
          className="icon-btn"
          title={paused ? t("Resume") : t("Pause")}
          onClick={() => {
            if (paused) void api.transferResume(job.id);
            else void api.transferPause(job.id);
            useTransfers.setState((s) => ({ jobs: { ...s.jobs, [job.id]: { ...s.jobs[job.id], paused: !paused } } }));
          }}
        >
          {paused ? <Play size={13} /> : <Pause size={13} />}
        </button>
        <button className="icon-btn" title={t("Cancel")} onClick={() => void api.transferCancel(job.id)}>
          <X size={14} />
        </button>
      </div>
      <div className={`progress${paused ? " paused" : ""}${!p || p.phase === "preparing" ? " indeterminate" : ""}`}>
        <i style={{ width: `${Math.min(100, frac * 100)}%` }} />
      </div>
      {p?.current && <div className="job-file muted truncate small">{basename(p.current)}</div>}
    </div>
  );
}

/** Toolbar indicator + popover listing running transfers. */
export function TransfersIndicator() {
  const jobs = useTransfers(useShallow((s) => Object.values(s.jobs)));
  const open = useUi((s) => s.transfersOpen);
  const set = useUi((s) => s.set);
  if (!jobs.length && !open) return null;
  const totalDone = jobs.reduce((a, j) => a + (j.progress?.bytesDone ?? 0), 0);
  const total = jobs.reduce((a, j) => a + (j.progress?.bytesTotal ?? 0), 0);
  const frac = total ? totalDone / total : 0;
  const r = 8;
  const c = 2 * Math.PI * r;
  return (
    <>
      <button className={`transfers-btn${open ? " on" : ""}`} onClick={() => set({ transfersOpen: !open })} title={t("Transfers")}>
        {jobs.length ? (
          <svg width="22" height="22" viewBox="0 0 22 22">
            <circle cx="11" cy="11" r={r} fill="none" stroke="var(--separator-strong)" strokeWidth="2.2" />
            <circle cx="11" cy="11" r={r} fill="none" stroke="var(--accent)" strokeWidth="2.2" strokeDasharray={c} strokeDashoffset={c * (1 - frac)} strokeLinecap="round" transform="rotate(-90 11 11)" />
          </svg>
        ) : (
          <ArrowDownUp size={15} />
        )}
      </button>
      {open && (
        <div className="transfers-pop" onMouseDown={(e) => e.stopPropagation()}>
          <div className="transfers-head">
            <span>{t("Transfers")}</span>
            <button className="icon-btn" onClick={() => set({ transfersOpen: false })}>
              <X size={13} />
            </button>
          </div>
          {jobs.length ? jobs.map((j) => <JobRow key={j.id} job={j} />) : <div className="muted transfers-empty">{t("No active transfers")}</div>}
        </div>
      )}
    </>
  );
}
