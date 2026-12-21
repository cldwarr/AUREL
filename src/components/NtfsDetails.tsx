/** Windows-only details under the file info: permissions (ACL), alternate data streams with the
 *  "downloaded from the internet" mark, and hard links. Loaded when the item is shown. */
import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { properties } from "../actions";
import { t } from "../i18n";
import { api } from "../ipc/api";
import type { FileSecurity, NtfsInfo } from "../ipc/types";
import { formatSize } from "../lib/format";
import { basename, parent } from "../lib/path";
import { refreshPath, type FileItem } from "../state/listing";
import { reportError, useUi } from "../state/ui";
import { useSelection } from "../state/selection";
import { useWorkspace } from "../state/workspace";

const LEVEL: Record<string, string> = {
  full: "Full control",
  modify: "Modify",
  readExecute: "Read & execute",
  read: "Read",
  write: "Write",
  special: "Special",
};

const SCOPE: Record<string, string> = {
  this: "This item only",
  all: "This folder, subfolders and files",
  thisAndSubfolders: "This folder and subfolders",
  thisAndFiles: "This folder and files",
  subfoldersAndFiles: "Subfolders and files only",
  subfolders: "Subfolders only",
  files: "Files only",
};

/** Zone ids of the Zone.Identifier stream. */
const ZONE: Record<string, string> = { "0": "This computer", "1": "Local intranet", "2": "Trusted sites", "3": "Internet", "4": "Restricted sites" };

function reveal(path: string) {
  const dir = parent(path);
  if (!dir) return;
  const ws = useWorkspace.getState();
  ws.navigate(ws.activePane, dir);
  const tab = ws.panes[ws.activePane].active;
  window.setTimeout(() => useSelection.getState().setMany(tab, [path], path), 300);
}

function Security({ item }: { item: FileItem }) {
  const [open, setOpen] = useState(false);
  const [sec, setSec] = useState<FileSecurity | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setSec(null);
    setError("");
  }, [item.path]);
  useEffect(() => {
    if (!open || sec) return;
    let live = true;
    api
      .fileSecurity(item.path)
      .then((s) => live && setSec(s))
      .catch((e) => live && setError(String(e?.message ?? e)));
    return () => {
      live = false;
    };
  }, [open, sec, item.path]);
  return (
    <section className="ntfs">
      <button className="ntfs-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={12} className={open ? "open" : ""} />
        {t("Permissions")}
      </button>
      {open && (
        <div className="ntfs-body">
          {error && <p className="muted small">{error}</p>}
          {!sec && !error && <p className="muted small">{t("Loading…")}</p>}
          {sec && (
            <>
              <p className="small">
                <span className="muted">{t("Owner")}:</span> <span className="selectable">{sec.owner || "—"}</span>
              </p>
              <ul className="acl">
                {sec.entries.map((e, i) => (
                  <li key={i} title={`${e.sid}\n${t(SCOPE[e.scope])}\n0x${e.mask.toString(16)}`}>
                    <span className="truncate">{e.account}</span>
                    <span className={`acl-level${e.allow ? "" : " deny"}`}>
                      {e.allow ? "" : t("Deny") + ": "}
                      {t(LEVEL[e.level])}
                    </span>
                    {e.inherited && <span className="muted acl-inh">{t("inherited")}</span>}
                  </li>
                ))}
              </ul>
              {sec.protected && <p className="muted small">{t("Doesn't inherit permissions from the parent folder")}</p>}
            </>
          )}
          <button className="link small" onClick={() => properties(item.path)}>
            {t("Edit Permissions…")}
          </button>
        </div>
      )}
    </section>
  );
}

export function NtfsDetails({ item }: { item: FileItem }) {
  const [info, setInfo] = useState<NtfsInfo | null>(null);
  const [zone, setZone] = useState<{ zone?: string; from?: string } | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    setInfo(null);
    setZone(null);
    api
      .ntfsInfo(item.path)
      .then(async (i) => {
        if (!live) return;
        setInfo(i);
        if (i.streams.some((s) => s.name === "Zone.Identifier")) {
          const text = await api.readStream(item.path, "Zone.Identifier").catch(() => "");
          const get = (k: string) => text.match(new RegExp(`^${k}=(.*)$`, "mi"))?.[1]?.trim();
          if (live) setZone({ zone: get("ZoneId"), from: get("HostUrl") ?? get("ReferrerUrl") });
        }
      })
      .catch(() => live && setInfo(null));
    return () => {
      live = false;
    };
  }, [item, version]);

  const unblock = async () => {
    try {
      await api.unblockFile([item.path]);
      useUi.getState().toast(t("“{name}” is no longer marked as downloaded from the internet", { name: item.name }), "success");
      setVersion((v) => v + 1);
    } catch (e) {
      reportError(e, t("Unblock"));
    }
  };

  const other = info?.streams.filter((s) => s.name !== "Zone.Identifier") ?? [];
  return (
    <>
      {zone && (
        <div className="ntfs-zone">
          <p className="small">
            {t("Downloaded from the internet")}
            {zone.zone && ZONE[zone.zone] ? ` (${t(ZONE[zone.zone])})` : ""}
          </p>
          {zone.from && (
            <p className="muted small truncate selectable" title={zone.from}>
              {zone.from}
            </p>
          )}
          <button className="btn subtle" onClick={() => void unblock()} title={t("Remove the mark so Windows stops warning when it is opened")}>
            {t("Unblock")}
          </button>
        </div>
      )}
      {info && info.linkCount > 1 && (
        <section className="ntfs">
          <div className="ntfs-title small">{t("Hard links: {n}", { n: info.linkCount })}</div>
          <ul className="ntfs-list">
            {info.links.map((l) => (
              <li key={l}>
                <button className="link small truncate" title={l} onClick={() => reveal(l)} disabled={l.toLowerCase() === item.path.toLowerCase()}>
                  {l}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {other.length > 0 && (
        <section className="ntfs">
          <div className="ntfs-title small">{t("Alternate data streams")}</div>
          <ul className="ntfs-list">
            {other.map((s) => (
              <li key={s.name} className="small">
                <span className="truncate selectable">:{s.name}</span> <span className="muted">{formatSize(s.size)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Security item={item} />
    </>
  );
}

/** "Create Hard Link…": another name for the same file (same drive). */
export async function createHardLink(item: FileItem) {
  const { promptDialog } = await import("../state/ui");
  const dot = item.name.lastIndexOf(".");
  const suggestion = dot > 0 ? `${item.name.slice(0, dot)} (${t("link")})${item.name.slice(dot)}` : `${item.name} (${t("link")})`;
  const dir = parent(item.path)!;
  const target = await promptDialog({
    title: t("Create Hard Link"),
    message: t("A hard link is another name for the same file: both show the same contents, and the data stays until every name is deleted. Enter a name, or a full path on the same drive."),
    value: suggestion,
    confirmLabel: t("Create"),
  });
  if (!target?.trim()) return;
  const name = target.trim();
  const full = /^[a-z]:\\|^\\\\/i.test(name) ? name : `${dir}\\${name}`;
  try {
    await api.createHardLink(item.path, full);
    refreshPath(dir);
    if (parent(full) && parent(full) !== dir) refreshPath(parent(full)!);
    useUi.getState().toast(t("Created hard link “{name}”", { name: basename(full) }), "success");
  } catch (e) {
    reportError(e, t("Create Hard Link"));
  }
}
