import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { api } from "../ipc/api";
import type { Conflict, FsError, JobOp, OpKind, TransferProgress, TransferReport } from "../ipc/types";
import { basename, isWithin, join, parent, samePath } from "../lib/path";
import { plural } from "../lib/format";
import { refreshPath } from "./listing";
import { ui } from "./ui";

import { t, trError } from "../i18n";
export interface Job {
  id: number;
  op: JobOp;
  count: number;
  dest: string;
  progress: TransferProgress | null;
  paused: boolean;
  startedAt: number;
}

export type Question =
  | { kind: "conflict"; id: number; job: number; data: Conflict }
  | { kind: "error"; id: number; job: number; data: FsError };

interface TransferStore {
  jobs: Record<number, Job>;
  questions: Question[];
  recent: { id: number; op: JobOp; count: number; dest: string; report: TransferReport; at: number }[];
  answered: (id: number) => void;
}

export const useTransfers = create<TransferStore>((set) => ({
  jobs: {},
  questions: [],
  recent: [],
  answered: (id) => set((s) => ({ questions: s.questions.filter((q) => q.id !== id) })),
}));

/** Selection to apply once a job finishes (e.g. select pasted items). */
const onDone = new Map<number, (report: TransferReport) => void>();

/** Reports of jobs that finished before their starter registered a callback (tiny jobs). */
const early = new Map<number, TransferReport>();

function whenDone(id: number, then?: (r: TransferReport) => void) {
  if (!then) return;
  const r = early.get(id);
  if (r) {
    early.delete(id);
    then(r);
  } else onDone.set(id, then);
}

/** What each copy / move job was asked to do (for retrying single items with admin rights). */
const requests = new Map<number, { op: OpKind; sources: string[]; dest: string }>();

/** For an "Access denied" on `errPath` during a job: the item to retry and the folder it goes to. */
export function elevatedRetryFor(job: number, errPath: string): { op: OpKind; src: string; destDir: string } | null {
  const r = requests.get(job);
  if (!r || !errPath) return null;
  for (const s of r.sources) {
    if (samePath(errPath, s)) return { op: r.op, src: s, destDir: r.dest };
    if (isWithin(errPath, s)) {
      // the failing item is inside a source folder: retry that item into the matching subfolder
      const rel = errPath.slice(s.replace(/\\+$/, "").length + 1);
      const relDir = parent(join(basename(s), rel));
      return { op: r.op, src: errPath, destDir: relDir ? join(r.dest, relDir) : r.dest };
    }
  }
  if (isWithin(errPath, r.dest) && !samePath(errPath, r.dest)) {
    // the failing path is the target: map it back to its source
    const rel = errPath.slice(r.dest.replace(/\\+$/, "").length + 1);
    const first = rel.split("\\")[0].toLowerCase();
    const s = r.sources.find((x) => basename(x).toLowerCase() === first);
    if (s) return { op: r.op, src: join(parent(s) ?? "", rel), destDir: parent(errPath) ?? r.dest };
  }
  return null;
}

export async function startTransfer(op: OpKind, sources: string[], dest: string, then?: (r: TransferReport) => void) {
  if (!sources.length) return;
  const id = await api.transferStart(op, sources, dest);
  requests.set(id, { op, sources, dest });
  if (requests.size > 64) requests.delete(requests.keys().next().value!);
  whenDone(id, then);
  return id;
}

/** Archive jobs (extract / compress) run in the backend's job table, not the transfer queue. */
export const isArchiveJob = (job: Pick<Job, "op">) => job.op === "extract" || job.op === "compress";

export async function startArchiveJob(start: Promise<number>, then?: (r: TransferReport) => void) {
  const id = await start;
  whenDone(id, then);
  return id;
}

let listening = false;
export async function listenTransfers() {
  if (listening) return;
  listening = true;
  await listen<{ job: number; info: { op: JobOp; count: number; dest: string } }>("transfer-started", (e) => {
    const { job, info } = e.payload;
    useTransfers.setState((s) => ({
      jobs: { ...s.jobs, [job]: { id: job, ...info, progress: null, paused: false, startedAt: Date.now() } },
    }));
    // open the panel only for operations that take a moment
    window.setTimeout(() => {
      if (useTransfers.getState().jobs[job]) ui().set({ transfersOpen: true });
    }, 900);
  });
  await listen<{ job: number; progress: TransferProgress }>("transfer-progress", (e) => {
    const { job, progress } = e.payload;
    useTransfers.setState((s) => (s.jobs[job] ? { jobs: { ...s.jobs, [job]: { ...s.jobs[job], progress } } } : {}));
  });
  await listen<{ job: number; id: number; data: Conflict }>("transfer-conflict", (e) => {
    useTransfers.setState((s) => ({ questions: [...s.questions, { kind: "conflict", ...e.payload }] }));
  });
  await listen<{ job: number; id: number; data: FsError }>("transfer-error", (e) => {
    useTransfers.setState((s) => ({ questions: [...s.questions, { kind: "error", ...e.payload }] }));
  });
  await listen<number>("transfer-answered", ({ payload }) => useTransfers.getState().answered(payload));
  await listen<{ job: number; report: TransferReport }>("transfer-done", (e) => {
    const { job, report } = e.payload;
    const j = useTransfers.getState().jobs[job];
    useTransfers.setState((s) => {
      const { [job]: _, ...rest } = s.jobs;
      return {
        jobs: rest,
        questions: s.questions.filter((q) => q.job !== job),
        recent: j ? [{ id: job, op: j.op, count: j.count, dest: j.dest, report, at: Date.now() }, ...s.recent].slice(0, 8) : s.recent,
      };
    });
    if (j) {
      refreshPath(j.dest);
      for (const c of report.created) {
        const p = parent(c);
        if (p) refreshPath(p);
      }
    }
    if (Object.keys(useTransfers.getState().jobs).length === 0) {
      window.setTimeout(() => {
        if (Object.keys(useTransfers.getState().jobs).length === 0) ui().set({ transfersOpen: false });
      }, 1200);
    }
    if (report.errors.length && !report.cancelled) {
      const first = report.errors[0];
      const error = trError(first.message);
      const items = plural(report.errors.length, "item");
      const msg =
        j?.op === "extract"
          ? t("Couldn't extract: {error}", { error })
          : j?.op === "compress"
            ? t("Couldn't create the archive: {error}", { error })
            : t(j?.op === "move" ? "{items} couldn't be moved: {error}" : "{items} couldn't be copied: {error}", { items, error });
      ui().toast(msg, "error");
    } else if (report.skippedNames?.length) {
      ui().toast(t("{items} in the archive were skipped (links or unsafe paths).", { items: plural(report.skippedNames.length, "item") }), "info");
    }
    const cb = onDone.get(job);
    if (cb) {
      onDone.delete(job);
      cb(report);
    } else {
      early.set(job, report);
      if (early.size > 32) early.delete(early.keys().next().value!);
    }
  });
}
