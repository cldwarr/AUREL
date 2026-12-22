import { useEffect, useState } from "react";
import { properties } from "../actions";
import { api, nextJobId } from "../ipc/api";
import { ATTR, type SizeInfo } from "../ipc/types";
import { kindLabel } from "../lib/filetypes";
import { formatDateFull, formatSize, plural } from "../lib/format";
import type { FileItem } from "../state/listing";
import { everythingReady, useSearch } from "../state/search";
import { reportError } from "../state/ui";
import { Preview } from "./Preview";
import { NtfsDetails } from "./NtfsDetails";
import { inArchive, isVirtual } from "../lib/path";

import { t } from "../i18n";
/** Folder size: instant from Everything's index when available (or already known), otherwise
 *  on demand by walking the folder (which also counts files and sub-folders). */
function FolderSize({ path, known }: { path: string; known?: number }) {
  const [info, setInfo] = useState<SizeInfo | null>(null);
  const [job, setJob] = useState<number | null>(null);
  const [indexed, setIndexed] = useState<number | null>(known ?? null);
  const evSizes = useSearch((s) => everythingReady(s.status) && !!s.status?.folderSizes);
  useEffect(() => {
    setInfo(null);
    setIndexed(known ?? null);
    let live = true;
    if (known === undefined && evSizes)
      api
        .everythingFolderSize(path)
        .then((size) => live && size !== null && setIndexed(size))
        .catch(() => {});
    return () => {
      live = false;
      if (job) void api.cancelJob(job);
    };
  }, [path, known, evSizes]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async () => {
    const id = nextJobId();
    setJob(id);
    try {
      setInfo(await api.folderSize(path, id));
    } catch (e) {
      reportError(e, t("Folder size"));
    } finally {
      setJob(null);
    }
  };
  if (info)
    return (
      <span>
        {formatSize(info.bytes)} · {plural(info.files, "file")}, {plural(info.dirs, "folder")}
        {info.skipped > 0 && <span className="muted"> ({t("{n} not accessible", { n: info.skipped })})</span>}
      </span>
    );
  if (job)
    return (
      <span className="muted">
        {t("Calculating…")}{" "}<button className="link" onClick={() => api.cancelJob(job)}>{t("Stop")}</button>
      </span>
    );
  if (indexed !== null)
    return (
      <span>
        {formatSize(indexed, true)}{" "}
        <button className="link" onClick={run} title={t("Walk the folder to count its files and sub-folders")}>
          {t("Count items")}
        </button>
      </span>
    );
  return <button className="link" onClick={run}>{t("Calculate")}</button>;
}

function Hash({ path }: { path: string }) {
  const [hash, setHash] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setHash(null), [path]);
  if (hash) return <span className="mono selectable hash">{hash}</span>;
  return busy ? (
    <span className="muted">{t("Computing…")}</span>
  ) : (
    <button
      className="link"
      onClick={async () => {
        setBusy(true);
        try {
          setHash(await api.hashFile(path, nextJobId()));
        } catch (e) {
          reportError(e, t("Hash"));
        } finally {
          setBusy(false);
        }
      }}
    >
      {t("Compute SHA-256")}
    </button>
  );
}

export function InfoPanel({ items, dirItem }: { items: FileItem[]; dirItem?: FileItem }) {
  if (items.length > 1) {
    const total = items.reduce((a, i) => a + (i.isDir && !i.sizeKnown ? 0 : i.size), 0);
    const folders = items.filter((i) => i.isDir).length;
    return (
      <div className="info multi">
        <div className="info-stack">
          {items.slice(0, 3).map((i, n) => (
            <div key={i.path} className="info-stack-item" style={{ transform: `rotate(${(n - 1) * 6}deg) translateY(${n * 2}px)` }}>
              <Preview item={i} bar />
            </div>
          ))}
        </div>
        <h3>{plural(items.length, "item")}</h3>
        <p className="muted">
          {folders > 0 && `${plural(folders, "folder")} · `}
          {formatSize(total)}
          {folders > 0 && t(" + folders")}
        </p>
      </div>
    );
  }
  const item = items[0] ?? dirItem;
  if (!item) return <div className="info empty muted">{t("No selection")}</div>;
  const rows: [string, React.ReactNode][] = [
    [t("Kind"), kindLabel(item.ext, item.isDir, item.link)],
    [t("Size"), item.isDir ? <FolderSize path={item.path} known={item.sizeKnown ? item.size : undefined} /> : formatSize(item.size, true)],
    [t("Created"), formatDateFull(item.created)],
    [t("Modified"), formatDateFull(item.modified)],
    [t("Where"), <span className="selectable break">{item.path}</span>],
  ];
  const attrs = [
    item.attrs & ATTR.READONLY && t("Read-only"),
    item.attrs & ATTR.HIDDEN && t("Hidden"),
    item.attrs & 0x4 && t("System"),
    item.attrs & ATTR.COMPRESSED && t("Compressed"),
    item.attrs & ATTR.ENCRYPTED && t("Encrypted"),
    item.attrs & (ATTR.OFFLINE | ATTR.RECALL_ON_DATA_ACCESS) && t("Online-only"),
  ].filter(Boolean);
  if (attrs.length) rows.push([t("Attributes"), attrs.join(", ")]);
  if (!item.isDir && item.size < 4 * 1024 ** 3 && !isVirtual(item.path)) rows.push(["SHA-256", <Hash path={item.path} />]);
  return (
    <div className="info">
      <div className="info-preview">
        <Preview item={item} />
      </div>
      <h3 className="selectable">{item.name}</h3>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k} className="info-row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {!isVirtual(item.path) && !inArchive(item.path) && <NtfsDetails item={item} />}
      <button className="btn subtle" disabled={isVirtual(item.path)} onClick={() => properties(item.path)}>
        {t("Properties…")}
      </button>
    </div>
  );
}
