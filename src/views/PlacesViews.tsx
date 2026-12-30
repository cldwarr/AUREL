import { useShallow } from "zustand/react/shallow";
import { Disc3, HardDrive, Monitor, RotateCcw, Server, Smartphone, Trash2, Usb } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { navigate, openInNewWindow } from "../actions";
import { FolderIcon, type FolderGlyph } from "../components/FileIcon";
import { api } from "../ipc/api";
import type { Drive, RecycledItem } from "../ipc/types";
import { formatDate, formatSize, plural } from "../lib/format";
import { refreshPath } from "../state/listing";
import { knownLabel, useSystem } from "../state/system";
import { confirmDialog, reportError, ui, useUi } from "../state/ui";
import { useWorkspace, type PaneId } from "../state/workspace";
import { iconUrl } from "../components/FileIcon";
import { extOf, rememberShell, shellPath, VIRTUAL } from "../lib/path";
import type { ShellItem } from "../ipc/types";

import { joinsOf } from "./ColumnView";
import { t } from "../i18n";
function DriveCard({ d, pane }: { d: Drive; pane: PaneId }) {
  const used = d.total ? 1 - d.free / d.total : 0;
  const Icon = d.kind === "removable" ? Usb : d.kind === "network" ? Server : d.kind === "optical" ? Disc3 : HardDrive;
  const label = d.label || (d.kind === "fixed" ? t("Local Disk") : d.kind === "removable" ? t("USB Drive") : d.kind === "network" ? t("Network Drive") : t("Drive"));
  return (
    <button
      className="drive-card"
      data-drop-path={d.ready ? d.path : undefined}
      onDoubleClick={() => navigate(d.path, pane)}
      onClick={(e) => e.detail === 1 && navigate(d.path, pane)}
      onContextMenu={(e) => {
        e.preventDefault();
        useUi.getState().openMenu({
          x: e.clientX,
          y: e.clientY,
          items: [
            { id: "open", label: t("Open"), run: () => navigate(d.path, pane) },
            { id: "tab", label: t("Open in New Tab"), run: () => useWorkspace.getState().newTab(pane, d.path) },
            { id: "win", label: t("Open in New Window"), run: () => openInNewWindow(d.path) },
            { id: "s", label: "", separator: true },
            { id: "props", label: t("Properties"), run: () => api.properties(d.path).catch((err) => reportError(err)) },
          ],
        });
      }}
    >
      <Icon size={30} strokeWidth={1.4} className="drive-icon" />
      <div className="drive-meta">
        <div className="drive-name truncate">
          <strong>{d.letter}:</strong> {label}
        </div>
        {d.ready ? (
          <>
            <div className={`meter${used >= 0.9 ? " critical" : used >= 0.8 ? " warning" : ""}`}>
              <i style={{ width: `${used * 100}%` }} />
            </div>
            <div className="muted tnum drive-free">
              {t("{free} free of {total}", { free: formatSize(d.free), total: formatSize(d.total) })}
            </div>
          </>
        ) : (
          <div className="muted">{t("Not available")}</div>
        )}
      </div>
    </button>
  );
}

/** A phone, camera or network computer: opens its shell folder. */
function ShellCard({ item, pane, icon }: { item: ShellItem; pane: PaneId; icon: "device" | "computer" }) {
  // network computers have a UNC name; everything else is browsed through the shell
  const path = /^\\\\[^\\]+$/.test(item.id) ? item.id : shellPath(item.id);
  const Icon = icon === "device" ? Smartphone : Monitor;
  return (
    <button className="drive-card" data-drop-path={icon === "device" ? path : undefined} onClick={() => navigate(path, pane)} title={item.id}>
      <Icon size={30} strokeWidth={1.4} className="drive-icon" />
      <div className="drive-meta">
        <div className="drive-name truncate">{item.name}</div>
        <div className="muted drive-free">{icon === "device" ? t("Portable device") : item.id}</div>
      </div>
    </button>
  );
}

export function ThisPCView({ pane }: { pane: PaneId }) {
  const drives = useSystem((s) => s.drives);
  const devices = useSystem((s) => s.devices);
  const known = useSystem((s) => s.known);
  useEffect(() => void useSystem.getState().refreshDrives(), []);
  const folders = (["desktop", "downloads", "documents", "pictures", "music", "videos"] as const).filter((k) => known[k]);
  return (
    <div className="places">
      <h2 className="places-title">{t("Folders")}</h2>
      <div className="known-grid">
        {folders.map((k) => (
          <button key={k} className="known-card" data-drop-path={known[k]} onClick={() => navigate(known[k]!, pane)}>
            <FolderIcon size={52} glyph={k as FolderGlyph} />
            <span>{knownLabel(k)}</span>
          </button>
        ))}
      </div>
      <h2 className="places-title">{t("Devices and drives")}</h2>
      <div className="drive-grid">
        {drives.filter((d) => d.kind !== "network").map((d) => (
          <DriveCard key={d.path} d={d} pane={pane} />
        ))}
        {devices.map((d) => (
          <ShellCard key={d.id} item={d} pane={pane} icon="device" />
        ))}
      </div>
      {drives.some((d) => d.kind === "network") && (
        <>
          <h2 className="places-title">{t("Network locations")}</h2>
          <div className="drive-grid">
            {drives.filter((d) => d.kind === "network").map((d) => (
              <DriveCard key={d.path} d={d} pane={pane} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** Computers Windows discovered on the network (slow: loaded on demand, cached per session). */
let computersCache: ShellItem[] | null = null;
function NetworkComputers({ pane }: { pane: PaneId }) {
  const [list, setList] = useState<ShellItem[] | null>(computersCache);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      computersCache = await api.networkComputers();
      for (const c of computersCache) if (!c.id.startsWith("\\\\")) rememberShell(shellPath(c.id), c.name, VIRTUAL.network);
      setList(computersCache);
    } catch (e) {
      setError(String((e as { message?: string })?.message ?? e));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (!computersCache) void load();
  }, [load]);
  return (
    <>
      <h2 className="places-title">
        {t("Computers and devices")}{" "}
        <button className="link small" disabled={busy} onClick={() => void load()}>
          {busy ? t("Searching…") : t("Refresh")}
        </button>
      </h2>
      {error ? (
        <p className="muted">{error}</p>
      ) : list && list.length > 0 ? (
        <div className="drive-grid">
          {list.map((c) => (
            <ShellCard key={c.id} item={c} pane={pane} icon="computer" />
          ))}
        </div>
      ) : (
        !busy && <p className="muted">{t("No computers found. Network discovery may be turned off in Windows.")}</p>
      )}
    </>
  );
}

export function NetworkView({ pane }: { pane: PaneId }) {
  const drives = useSystem(useShallow((s) => s.drives.filter((d) => d.kind === "network")));
  const [value, setValue] = useState("\\\\");
  const go = async () => {
    try {
      const r = await api.resolvePath(value);
      navigate(r.path, pane);
    } catch (e) {
      reportError(e, t("Can't reach"));
    }
  };
  return (
    <div className="places">
      <h2 className="places-title">{t("Connect to a network location")}</h2>
      <div className="unc-row">
        <input
          className="field mono"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") void go();
          }}
          placeholder={t("\\\\server\\share")}
          spellCheck={false}
        />
        <button className="btn primary" onClick={go}>
          {t("Connect")}
        </button>
      </div>
      <p className="muted small">{t("Enter a UNC path such as \\\\NAS\\Media. Windows credentials are used automatically.")}</p>
      <NetworkComputers pane={pane} />
      <h2 className="places-title">{t("Mapped network drives")}</h2>
      {drives.length === 0 ? (
        <p className="muted">{t("No mapped network drives.")}</p>
      ) : (
        <div className="drive-grid">
          {drives.map((d) => (
            <DriveCard key={d.path} d={d} pane={pane} />
          ))}
        </div>
      )}
    </div>
  );
}

export function RecycleBinView({ pane }: { pane: PaneId }) {
  const [items, setItems] = useState<RecycledItem[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems(await api.recycleList());
      void useSystem.getState().refreshBin();
    } catch (e) {
      reportError(e, t("Recycle Bin"));
      setItems([]);
    }
  }, []);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  const total = useMemo(() => (items ?? []).reduce((a, i) => a + i.size, 0), [items]);
  const ids = [...selected];
  const tableRef = useRef<HTMLDivElement>(null);
  const virt = useVirtualizer({ count: items?.length ?? 0, getScrollElement: () => tableRef.current, estimateSize: () => 30, overscan: 10, scrollMargin: 26 });

  const run = async (fn: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await fn();
      ui().toast(done, "success");
      setSelected(new Set());
      await load();
    } catch (e) {
      reportError(e);
    } finally {
      setBusy(false);
    }
  };

  const restore = (list: string[]) =>
    run(async () => {
      const folders = new Set((items ?? []).filter((i) => list.includes(i.id)).map((i) => i.originalFolder));
      await api.recycleRestore(list);
      folders.forEach((f) => refreshPath(f));
    }, t("Restored {items}", { items: plural(list.length, "item") }));

  const purge = async (list: string[]) => {
    const ok = await confirmDialog({
      title: t("Permanently delete {what}?", { what: plural(list.length, "item") }),
      message: t("These items will be deleted immediately. You can't undo this action."),
      confirmLabel: t("Delete"),
      danger: true,
    });
    if (ok) await run(() => api.recyclePurge(list), t("Deleted {what}", { what: plural(list.length, "item") }));
  };

  const empty = async () => {
    const ok = await confirmDialog({
      title: t("Empty the Recycle Bin?"),
      message: t("All {items} ({size}) will be permanently deleted.", { items: plural(items?.length ?? 0, "item"), size: formatSize(total) }),
      confirmLabel: t("Empty Recycle Bin"),
      danger: true,
    });
    if (ok) await run(() => api.recycleEmpty(), t("Recycle Bin emptied"));
  };

  const toggle = (id: string, e: React.MouseEvent) => {
    setSelected((s) => {
      const n = new Set(e.ctrlKey ? s : []);
      if (e.ctrlKey && s.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };

  return (
    <div className="bin" onMouseDown={(e) => e.target === e.currentTarget && setSelected(new Set())} onClick={() => useWorkspace.getState().setActivePane(pane)}>
      <div className="bin-bar">
        <div>
          <div className="bin-title">{t("Recycle Bin")}</div>
          <div className="muted tnum">{items ? `${plural(items.length, "item")} · ${formatSize(total)}` : t("Loading…")}</div>
        </div>
        <div className="grow" />
        <button className="btn" disabled={!ids.length || busy} onClick={() => restore(ids)}>
          <RotateCcw size={14} />{" "}{t("Restore")}
        </button>
        <button className="btn" disabled={!ids.length || busy} onClick={() => purge(ids)}>
          {t("Delete")}
        </button>
        <button className="btn danger" disabled={!items?.length || busy} onClick={empty}>
          <Trash2 size={14} />{" "}{t("Empty")}
        </button>
      </div>
      {items && items.length === 0 ? (
        <div className="empty-state">
          <Trash2 size={42} strokeWidth={1.2} />
          <div>{t("The Recycle Bin is empty")}</div>
        </div>
      ) : (
        <div className="bin-table" ref={tableRef}>
          <div className="bin-row head">
            <span>{t("Name")}</span>
            <span>{t("Original Location")}</span>
            <span>{t("Date Deleted")}</span>
            <span className="r">{t("Size")}</span>
          </div>
          <div className="bin-rows" style={{ height: virt.getTotalSize() }}>
          {virt.getVirtualItems().map((v) => {
            const it = items?.[v.index];
            return it && (
            <div
              key={it.id}
              style={{ transform: `translateY(${v.start - 26}px)` }}
              className={`bin-row${selected.has(it.id) ? ` selected${joinsOf(v.index, (i) => !!items?.[i] && selected.has(items[i].id))}` : ""}`}
              onMouseDown={(e) => toggle(it.id, e)}
              onDoubleClick={() => restore([it.id])}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!selected.has(it.id)) setSelected(new Set([it.id]));
                const list = selected.has(it.id) ? ids : [it.id];
                useUi.getState().openMenu({
                  x: e.clientX,
                  y: e.clientY,
                  items: [
                    { id: "restore", label: t("Restore"), run: () => restore(list) },
                    { id: "open", label: t("Open Original Location"), run: () => navigate(it.originalFolder, pane) },
                    { id: "s", label: "", separator: true },
                    { id: "delete", label: t("Delete Permanently"), danger: true, run: () => purge(list) },
                  ],
                });
              }}
            >
              <span className="bin-name">
                {it.isDir ? <FolderIcon size={18} /> : <img src={iconUrl({ path: it.id, ext: extOf(it.name), isDir: false }, 18)} width={18} height={18} alt="" />}
                <span className="truncate">{it.name}</span>
              </span>
              <span className="truncate muted" title={it.originalFolder}>
                {it.originalFolder}
              </span>
              <span className="muted tnum">{formatDate(it.deleted)}</span>
              <span className="muted tnum r">{it.isDir ? "—" : formatSize(it.size)}</span>
            </div>
            );
          })}
          </div>
        </div>
      )}
    </div>
  );
}
