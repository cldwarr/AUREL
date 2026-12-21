/**
 * Updates from GitHub Releases (tauri-plugin-updater).
 *
 * Every release on https://github.com/cldwarr/AUREL/releases carries `latest.json` and the signed
 * installer. AUREL checks shortly after start and every 6 hours (Settings → Updates), and only
 * offers the update: installing restarts the app, so it never happens on its own while the user
 * works. The installer is verified against the public key built into the app before it runs.
 */
import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { create } from "zustand";
import { t } from "./i18n";
import { settings } from "./state/settings";
import { useTransfers } from "./state/transfers";
import { confirmDialog, ui } from "./state/ui";

type Status = "idle" | "checking" | "upToDate" | "available" | "downloading" | "installing" | "error";

interface UpdateStore {
  current: string;
  status: Status;
  /** version offered by the latest release */
  latest: string | null;
  notes: string;
  /** 0..1 while downloading, null when the size is unknown */
  progress: number | null;
  error: string | null;
  checkedAt: number | null;
}

export const useUpdates = create<UpdateStore>(() => ({
  current: "",
  status: "idle",
  latest: null,
  notes: "",
  progress: null,
  error: null,
  checkedAt: null,
}));

let pending: Update | null = null;
let notified: string | null = null;

/** Asks GitHub for a newer release. `manual` reports "up to date" and errors to the user too. */
export async function checkForUpdates(manual = false): Promise<void> {
  const s = useUpdates.getState();
  if (s.status === "checking" || s.status === "downloading" || s.status === "installing") return;
  useUpdates.setState({ status: "checking", error: null });
  try {
    const update = await check({ timeout: 20_000 });
    pending = update;
    if (!update) {
      useUpdates.setState({ status: "upToDate", latest: null, notes: "", checkedAt: Date.now() });
      if (manual) ui().toast(t("AUREL is up to date"), "success");
      return;
    }
    useUpdates.setState({ status: "available", latest: update.version, notes: update.body ?? "", checkedAt: Date.now() });
    if (manual || notified !== update.version) {
      notified = update.version;
      ui().toast(t("AUREL {version} is available", { version: update.version }), "info", {
        label: t("Update"),
        run: () => void installUpdate(),
      });
    }
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    useUpdates.setState({ status: "error", error: msg, checkedAt: Date.now() });
    if (manual) ui().toast(t("Couldn't check for updates: {error}", { error: msg }), "error");
  }
}

/** Downloads, verifies and installs the update, then restarts AUREL. */
export async function installUpdate(): Promise<void> {
  if (!pending) await checkForUpdates(true);
  const update = pending;
  if (!update) return;
  if (Object.keys(useTransfers.getState().jobs).length) {
    const ok = await confirmDialog({
      title: t("Install the update now?"),
      message: t("AUREL restarts to install it, which stops the copy and move operations that are running."),
      confirmLabel: t("Install and Restart"),
      danger: true,
    });
    if (!ok) return;
  }
  let total = 0;
  let done = 0;
  useUpdates.setState({ status: "downloading", progress: null, error: null });
  try {
    await update.downloadAndInstall((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? 0;
      else if (ev.event === "Progress") {
        done += ev.data.chunkLength;
        useUpdates.setState({ progress: total ? done / total : null });
      } else if (ev.event === "Finished") useUpdates.setState({ status: "installing", progress: 1 });
    });
    await relaunch();
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    useUpdates.setState({ status: "error", error: msg });
    ui().toast(t("Couldn't install the update: {error}", { error: msg }), "error");
  }
}

const SIX_HOURS = 6 * 60 * 60 * 1000;

/** Reads the running version and schedules automatic checks (if enabled in Settings). */
export function startUpdateChecks(): () => void {
  void getVersion().then((v) => useUpdates.setState({ current: v }));
  if (import.meta.env.DEV) return () => {}; // dev builds are not installed; nothing to update
  const run = () => settings().autoUpdate && void checkForUpdates(false);
  const first = window.setTimeout(run, 15_000);
  const every = window.setInterval(run, SIX_HOURS);
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
