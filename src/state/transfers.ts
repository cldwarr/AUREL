import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { api } from "../ipc/api";
import type { Conflict, FsError, OpKind, TransferProgress, TransferReport } from "../ipc/types";
import { parent } from "../lib/path";
import { plural } from "../lib/format";
import { refreshPath } from "./listing";
import { ui } from "./ui";

import { t, trError } from "../i18n";
export interface Job {
  id: number;
  op: OpKind;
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
  recent: { id: number; op: OpKind; count: number; dest: string; report: TransferReport; at: number }[];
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

export async function startTransfer(op: OpKind, sources: string[], dest: string, then?: (r: TransferReport) => void) {
  if (!sources.length) return;
  const id = await api.transferStart(op, sources, dest);
  if (then) onDone.set(id, then);
  return id;
}

let listening = false;
export async function listenTransfers() {
  if (listening) return;
  listening = true;
  await listen<{ job: number; info: { op: OpKind; count: number; dest: string } }>("transfer-started", (e) => {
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
    if (report.errors.length) {
      const first = report.errors[0];
      ui().toast(
        t(j?.op === "move" ? "{items} couldn't be moved: {error}" : "{items} couldn't be copied: {error}", { items: plural(report.errors.length, "item"), error: trError(first.message) }),
        "error",
      );
    }
    onDone.get(job)?.(report);
    onDone.delete(job);
  });
}
