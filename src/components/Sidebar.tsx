import { ChevronRight, Clock, HardDrive, Smartphone, Monitor, Network, Plus, Trash2, Usb, Disc3, Server } from "lucide-react";
import { useState, type DragEvent, type ReactNode } from "react";
import { dropOp, navigate, openInNewWindow, pinToSidebar, transfer, unpin } from "../actions";
import { api } from "../ipc/api";
import { formatSize } from "../lib/format";
import { basename, isShellPath, isVirtual, samePath, shellPath, tagPath, VIRTUAL } from "../lib/path";
import { TAGS, tagName, toggleTag } from "../lib/tags";
import { noteOpened } from "../lib/recent";
import { FileIcon } from "./FileIcon";
import { extOf } from "../lib/path";
import { useSettings, type SidebarLink, type SidebarSection } from "../state/settings";
import { folderGlyphOf, knownLabel, resolveLink, useSystem } from "../state/system";
import { promptDialog, reportError, useUi, type MenuItem } from "../state/ui";
import { currentPath, useWorkspace } from "../state/workspace";
import { FolderIcon, FolderSymbol, glyphColors, useFolderColor, type Glyph } from "./FileIcon";
import { DRAG_MIME, readDrag } from "./dnd";

import { t } from "../i18n";
function useCurrentPath() {
  return useWorkspace((s) => {
    const p = s.panes[s.activePane];
    const t = p.tabs.find((x) => x.id === p.active) ?? p.tabs[0];
    return currentPath(t);
  });
}

interface RowProps {
  label: string;
  icon: ReactNode;
  path: string;
  active: boolean;
  trailing?: ReactNode;
  onContext?: (e: React.MouseEvent) => void;
  draggableId?: string;
  onReorder?: (draggedId: string, before: boolean) => void;
  /** a bookmarked file: opens instead of navigating */
  file?: boolean;
}

function Row({ label, icon, path, active, trailing, onContext, draggableId, onReorder, file }: RowProps) {
  const [drop, setDrop] = useState<"" | "into" | "before" | "after">("");
  const tag = path.startsWith("::tag:") ? path.slice(6) : null;
  const acceptsFiles = !file && (!isVirtual(path) || path === VIRTUAL.recycle || !!tag || isShellPath(path));
  const onDragOver = (e: DragEvent) => {
    const types = e.dataTransfer.types;
    if (types.includes("application/x-aurel-sidebar") && onReorder) {
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      setDrop(e.clientY < r.top + r.height / 2 ? "before" : "after");
      return;
    }
    if (types.includes(DRAG_MIME) && acceptsFiles) {
      e.preventDefault();
      e.dataTransfer.dropEffect = e.ctrlKey ? "copy" : "move";
      setDrop("into");
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const mode = drop;
    setDrop("");
    const sid = e.dataTransfer.getData("application/x-aurel-sidebar");
    if (sid && onReorder) return onReorder(sid, mode === "before");
    const data = readDrag(e.dataTransfer);
    if (!data) return;
    if (path === VIRTUAL.recycle) {
      api.recycle(data.paths).catch((err) => reportError(err, t("Delete")));
      return;
    }
    // dropping on a tag tags the items
    if (tag) return void toggleTag(data.paths.filter((p) => !useSettings.getState().tags[p.toLowerCase()]?.includes(tag)), tag);
    void transfer(dropOp(data.paths, path, e), data.paths, path);
  };
  return (
    <div
      data-drop-path={acceptsFiles ? path : undefined}
      className={`sb-row${active ? " active" : ""}${drop ? ` drop-${drop}` : ""}`}
      onClick={(e) =>
        file
          ? (noteOpened(path, false), api.openPath(path).catch((err) => reportError(err, t("Couldn't open “{name}”", { name: label }))))
          : e.ctrlKey
            ? useWorkspace.getState().newTab(useWorkspace.getState().activePane, path)
            : navigate(path)
      }
      onAuxClick={(e) => e.button === 1 && useWorkspace.getState().newTab(useWorkspace.getState().activePane, path, { background: true })}
      onContextMenu={onContext}
      onDragOver={onDragOver}
      onDragLeave={() => setDrop("")}
      onDrop={onDrop}
      draggable={!!draggableId}
      onDragStart={(e) => draggableId && e.dataTransfer.setData("application/x-aurel-sidebar", draggableId)}
      title={isVirtual(path) ? label : path}
      role="link"
    >
      <span className="sb-icon">{icon}</span>
      <span className="sb-label truncate">{label}</span>
      {trailing}
    </div>
  );
}

function Section({ id, title, children, onAdd }: { id: string; title: string; children: ReactNode; onAdd?: () => void }) {
  const collapsed = useSettings((s) => !!s.collapsed[id]);
  const set = useSettings((s) => s.set);
  return (
    <div className="sb-section">
      <div className="sb-title" onClick={() => set({ collapsed: { ...useSettings.getState().collapsed, [id]: !collapsed } })}>
        <span className="truncate">{title}</span>
        {onAdd && (
          <button className="sb-title-btn" onClick={(e) => (e.stopPropagation(), onAdd())} title={t("Add")}>
            <Plus size={13} />
          </button>
        )}
        <ChevronRight size={12} className={`sb-chevron${collapsed ? "" : " open"}`} />
      </div>
      <div className={`sb-items${collapsed ? " collapsed" : ""}`}>{children}</div>
    </div>
  );
}

/** Known folders get Explorer-style coloured symbols; pinned folders show their folder (with colour and emblem). */
function LinkIcon({ path, knownId }: { path: string; knownId?: string }) {
  const color = useFolderColor(path);
  const glyph = (knownId as Glyph | undefined) ?? folderGlyphOf(path);
  if (glyph && glyph !== "link" && glyphColors[glyph]) return <FolderSymbol glyph={glyph} size={17} />;
  return <FolderIcon size={17} color={color} />;
}

const DriveIcon = ({ kind }: { kind: string }) =>
  kind === "removable" ? <Usb size={16} /> : kind === "network" ? <Server size={16} /> : kind === "optical" ? <Disc3 size={16} /> : <HardDrive size={16} />;

export function Sidebar() {
  const favorites = useSettings((s) => s.favorites);
  const sections = useSettings((s) => s.sections);
  const set = useSettings((s) => s.set);
  const drives = useSystem((s) => s.drives);
  const devices = useSystem((s) => s.devices);
  const known = useSystem((s) => s.known);
  const binCount = useSystem((s) => s.binCount);
  const current = useCurrentPath();
  const openMenu = useUi((s) => s.openMenu);

  const linkMenu = (link: SidebarLink, sectionId: string | null) => (e: React.MouseEvent) => {
    e.preventDefault();
    const path = resolveLink(link.path);
    if (!path) return;
    const items: MenuItem[] = [
      { id: "open", label: t("Open"), run: () => navigate(path) },
      { id: "tab", label: t("Open in New Tab"), run: () => useWorkspace.getState().newTab(useWorkspace.getState().activePane, path) },
      { id: "win", label: t("Open in New Window"), run: () => openInNewWindow(path) },
      { id: "s1", label: "", separator: true },
      { id: "rename", label: t("Rename…"), disabled: link.path.startsWith("known:"), run: () => renameLink(link, sectionId) },
      { id: "remove", label: sectionId ? t("Remove from Section") : t("Remove from Favorites"), run: () => unpin(link.id) },
      { id: "s2", label: "", separator: true },
      { id: "props", label: t("Properties"), run: () => api.properties(path).catch((err) => reportError(err)) },
    ];
    openMenu({ x: e.clientX, y: e.clientY, items });
  };

  const renameLink = async (link: SidebarLink, sectionId: string | null) => {
    const label = await promptDialog({ title: t("Rename"), value: link.label ?? basename(link.path), confirmLabel: t("Rename") });
    if (!label) return;
    const st = useSettings.getState();
    if (sectionId) {
      set({ sections: st.sections.map((s) => (s.id === sectionId ? { ...s, items: s.items.map((i) => (i.id === link.id ? { ...i, label } : i)) } : s)) });
    } else {
      set({ favorites: st.favorites.map((f) => (f.id === link.id ? { ...f, label } : f)) });
    }
  };

  const reorder = (list: SidebarLink[], apply: (l: SidebarLink[]) => void) => (targetId: string) => (draggedId: string, before: boolean) => {
    const from = list.findIndex((l) => l.id === draggedId);
    if (from < 0 || draggedId === targetId) return;
    const next = [...list];
    const [moved] = next.splice(from, 1);
    let to = next.findIndex((l) => l.id === targetId);
    if (!before) to += 1;
    next.splice(to, 0, moved);
    apply(next);
  };

  const favReorder = reorder(favorites, (l) => set({ favorites: l }));

  const addSection = async () => {
    const title = await promptDialog({ title: t("New Sidebar Section"), value: "", placeholder: t("Section name"), confirmLabel: t("Create") });
    if (!title) return;
    set({ sections: [...sections, { id: `sec:${Date.now()}`, title, items: [] }] });
  };

  const sectionMenu = (sec: SidebarSection) => (e: React.MouseEvent) => {
    e.preventDefault();
    openMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { id: "add", label: t("Add Current Folder"), disabled: isVirtual(current), run: () => set({ sections: useSettings.getState().sections.map((s) => (s.id === sec.id ? { ...s, items: [...s.items, { id: `pin:${Date.now()}`, path: current, label: basename(current) }] } : s)) }) },
        { id: "rename", label: t("Rename Section…"), run: async () => { const name = await promptDialog({ title: t("Rename Section"), value: sec.title, confirmLabel: t("Rename") }); if (name) set({ sections: useSettings.getState().sections.map((s) => (s.id === sec.id ? { ...s, title: name } : s)) }); } },
        { id: "remove", label: t("Remove Section"), danger: true, run: () => set({ sections: useSettings.getState().sections.filter((s) => s.id !== sec.id) }) },
      ],
    });
  };

  const renderLink = (l: SidebarLink, sectionId: string | null, onReorder?: (id: string, before: boolean) => void) => {
    const path = resolveLink(l.path);
    if (!path) return null;
    const knownId = l.path.startsWith("known:") ? l.path.slice(6) : undefined;
    const label = l.label ?? (knownId ? knownLabel(knownId) : basename(path));
    return (
      <Row
        key={l.id}
        label={label}
        path={path}
        active={samePath(current, path)}
        icon={l.file ? <FileIcon item={{ name: basename(path), path, isDir: false, size: 0, modified: 0, created: 0, attrs: 0, link: 0, ext: extOf(basename(path)), hidden: false, system: false }} size={16} /> : <LinkIcon path={path} knownId={knownId} />}
        file={l.file}
        onContext={linkMenu(l, sectionId)}
        draggableId={l.id}
        onReorder={onReorder}
      />
    );
  };

  // dropping a folder on the Favorites header pins it
  const onFavDrop = (e: DragEvent) => {
    const data = readDrag(e.dataTransfer);
    if (!data) return;
    e.preventDefault();
    data.paths.forEach((p) => pinToSidebar(p));
  };

  return (
    <nav className="sidebar" aria-label={t("Sidebar")}>
      <div className="sb-drag" data-tauri-drag-region />
      <div className="sb-scroll">
        <div onDragOver={(e) => e.dataTransfer.types.includes(DRAG_MIME) && e.preventDefault()} onDrop={onFavDrop}>
          <Section id="favorites" title={t("Favorites")}>
            {favorites.map((l) => (l.path.startsWith("known:") && !known[l.path.slice(6) as keyof typeof known] ? null : renderLink(l, null, favReorder(l.id))))}
          </Section>
        </div>
        {sections.map((sec) => (
          <div key={sec.id} onContextMenu={sectionMenu(sec)}>
            <Section id={sec.id} title={sec.title}>
              {sec.items.length === 0 && <div className="sb-empty">{t("Drag folders here")}</div>}
              {sec.items.map((l) =>
                renderLink(l, sec.id, reorder(sec.items, (items) => set({ sections: useSettings.getState().sections.map((s) => (s.id === sec.id ? { ...s, items } : s)) }))(l.id)),
              )}
              <div
                className="sb-dropzone"
                onDragOver={(e) => e.dataTransfer.types.includes(DRAG_MIME) && e.preventDefault()}
                onDrop={(e) => {
                  const data = readDrag(e.dataTransfer);
                  if (!data) return;
                  e.preventDefault();
                  e.stopPropagation();
                  set({ sections: useSettings.getState().sections.map((s) => (s.id === sec.id ? { ...s, items: [...s.items, ...data.paths.map((p, i) => ({ id: `pin:${Date.now()}${i}`, path: p, label: basename(p) }))] } : s)) });
                }}
              />
            </Section>
          </div>
        ))}
        <Section id="locations" title={t("Locations")} onAdd={addSection}>
          <Row label={t("Recent")} path={VIRTUAL.recent} active={current === VIRTUAL.recent} icon={<Clock size={16} />} />
          <Row label={t("This PC")} path={VIRTUAL.thisPC} active={current === VIRTUAL.thisPC} icon={<Monitor size={16} />} />
          {drives.map((d) => (
            <Row
              key={d.path}
              label={d.label ? `${d.label} (${d.letter}:)` : `${d.kind === "fixed" ? t("Local Disk") : d.kind === "removable" ? t("USB Drive") : d.kind === "network" ? t("Network Drive") : t("Drive")} (${d.letter}:)`}
              path={d.path}
              active={samePath(current, d.path)}
              icon={<DriveIcon kind={d.kind} />}
              trailing={d.ready && d.total > 0 ? <span className="sb-meter" title={t("{free} free of {total}", { free: formatSize(d.free), total: formatSize(d.total) })}><i style={{ width: `${Math.round((1 - d.free / d.total) * 100)}%` }} /></span> : null}
              onContext={(e) => {
                e.preventDefault();
                openMenu({
                  x: e.clientX,
                  y: e.clientY,
                  items: [
                    { id: "open", label: t("Open"), run: () => navigate(d.path) },
                    { id: "tab", label: t("Open in New Tab"), run: () => useWorkspace.getState().newTab(useWorkspace.getState().activePane, d.path) },
                    { id: "s", label: "", separator: true },
                    { id: "props", label: t("Properties"), run: () => api.properties(d.path).catch((err) => reportError(err)) },
                  ],
                });
              }}
            />
          ))}
          {devices.map((d) => (
            <Row key={d.id} label={d.name} path={shellPath(d.id)} active={current === shellPath(d.id)} icon={<Smartphone size={16} />} />
          ))}
          <Row label={t("Network")} path={VIRTUAL.network} active={current === VIRTUAL.network} icon={<Network size={16} />} />
          <Row
            label={t("Recycle Bin")}
            path={VIRTUAL.recycle}
            active={current === VIRTUAL.recycle}
            icon={<Trash2 size={16} />}
            trailing={binCount > 0 ? <span className="sb-badge">{binCount > 999 ? "999+" : binCount}</span> : null}
          />
        </Section>
        <Section id="tags" title={t("Tags")}>
          {TAGS.map((g) => (
            <Row
              key={g.id}
              label={tagName(g.id)}
              path={tagPath(g.id)}
              active={current === tagPath(g.id)}
              icon={<span className="sb-tag" style={{ background: g.color }} />}
              onContext={(e) => {
                e.preventDefault();
                openMenu({
                  x: e.clientX,
                  y: e.clientY,
                  items: [
                    { id: "open", label: t("Open"), run: () => navigate(tagPath(g.id)) },
                    { id: "tab", label: t("Open in New Tab"), run: () => useWorkspace.getState().newTab(useWorkspace.getState().activePane, tagPath(g.id)) },
                    { id: "s", label: "", separator: true },
                    {
                      id: "rename",
                      label: t("Rename Tag…"),
                      run: async () => {
                        const name = await promptDialog({ title: t("Rename Tag"), value: tagName(g.id), confirmLabel: t("Rename") });
                        if (name?.trim()) set({ tagNames: { ...useSettings.getState().tagNames, [g.id]: name.trim() } });
                      },
                    },
                  ],
                });
              }}
            />
          ))}
        </Section>
      </div>
    </nav>
  );
}
