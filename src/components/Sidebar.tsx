import {
  Box, Camera, ChevronRight, CircleArrowDown, Clock, Cloud, SquareTerminal, Contact, Disc3, File, Film, Folder, Gamepad2, HardDrive, House, Image, Link, Monitor, Music, Network, PanelLeft, Plus, Search, Server, Settings2, Smartphone, SquareArrowOutUpRight, Star, PanelBottom, Trash2, Usb, type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { canEject, ejectDrive, navigate, newSidebarSection, openInNewWindow, pinnedLink, pinToSidebar, unpin } from "../actions";
import { beginLinkDrag, beginSectionDrag, moveSection, sectionOrder, useLinkSlot } from "../sidebarDrag";
import { api } from "../ipc/api";
import { formatSize } from "../lib/format";
import { comboLabel } from "../lib/keys";
import { basename, isShellPath, isVirtual, samePath, shellPath, tagPath, VIRTUAL } from "../lib/path";
import { TAGS, tagName } from "../lib/tags";
import { noteOpened } from "../lib/recent";
import { FileIcon } from "./FileIcon";
import { extOf } from "../lib/path";
import { useSettings, type SidebarLink, type SidebarSection } from "../state/settings";
import { folderGlyphOf, knownLabel, labelForPath, resolveLink, useSystem } from "../state/system";
import { promptDialog, reportError, useUi, type MenuItem } from "../state/ui";
import { currentPath, useWorkspace } from "../state/workspace";
import { FolderIcon, FolderSymbol, glyphColors, useFolderColor, type Glyph } from "./FileIcon";
import { EjectGlyph } from "./icons";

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
  /** a pinned folder or file: can be dragged to another place */
  link?: SidebarLink;
  /** the line that shows where something dragged would go */
  drop?: "" | "before" | "after";
}

function sidebarKey(e: React.KeyboardEvent<HTMLDivElement>) {
  if (e.target !== e.currentTarget || e.ctrlKey || e.altKey || e.metaKey) return;
  const row = e.currentTarget;
  const expanded = row.getAttribute("aria-expanded");
  if (e.key === "Enter" || e.key === " " ||
    (e.key === "ArrowRight" && expanded === "false") || (e.key === "ArrowLeft" && expanded === "true")) {
    row.click();
  } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
    const rows = Array.from(row.closest(".sidebar")!.querySelectorAll<HTMLElement>(".sb-title, .sb-row"))
      .filter(el => !el.closest("[inert]"));
    const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : rows.indexOf(row) + (e.key === "ArrowUp" ? -1 : 1);
    rows[next]?.focus();
  } else return;
  e.preventDefault();
  e.stopPropagation();
}

function Row({ label, icon, path, active, trailing, onContext, link, drop }: RowProps) {
  const file = link?.file;
  const acceptsFiles = !file && (!isVirtual(path) || path === VIRTUAL.recycle || path.startsWith("::tag:") || isShellPath(path));
  return (
    <div
      data-drop-path={acceptsFiles ? path : undefined}
      className={`sb-row${active ? " active" : ""}${drop ? ` drop-${drop}` : ""}`}
      data-link={link?.id}
      onPointerDown={link && ((e) => beginLinkDrag(e, link))}
      onClick={(e) =>
        file
          ? (noteOpened(path, false), api.openPath(path).catch((err) => reportError(err, t("Couldn't open “{name}”", { name: label }))))
          : e.ctrlKey
            ? useWorkspace.getState().newTab(useWorkspace.getState().activePane, path)
            : navigate(path)
      }
      onAuxClick={(e) => e.button === 1 && useWorkspace.getState().newTab(useWorkspace.getState().activePane, path, { background: true })}
      onContextMenu={onContext}
      title={isVirtual(path) ? label : path}
      role="link"
      tabIndex={0}
      aria-current={active ? "page" : undefined}
      onKeyDown={sidebarKey}
    >
      <span className="sb-icon">{icon}</span>
      <span className="sb-label truncate">{label}</span>
      {trailing}
    </div>
  );
}

/** One section: its title folds it, moves it when dragged, and has its own menu. `links`: folders can be pinned in it.
 *  `plain`: grey icons (drives, network), as opposed to the accent colour of folders. */
function Section({ id, title, children, onAdd, menu, links, plain }: { id: string; title: string; children: ReactNode; onAdd?: (e: React.MouseEvent) => void; menu: () => MenuItem[]; links?: boolean; plain?: boolean }) {
  const collapsed = useSettings((s) => !!s.collapsed[id]);
  const set = useSettings((s) => s.set);
  // folded, a drop goes into it all the same: the title shows it
  const target = useLinkSlot((s) => collapsed && s.slot?.list === id);
  return (
    <div className={`sb-section${plain ? " plain" : ""}`} data-section={id} data-links={links ? id : undefined}>
      <div
        role="button" tabIndex={0} aria-expanded={!collapsed} onKeyDown={sidebarKey}
        className={`sb-title${target ? " drop-into" : ""}`}
        onClick={() => set({ collapsed: { ...useSettings.getState().collapsed, [id]: !collapsed } })}
        onPointerDown={(e) => beginSectionDrag(e, id)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          useUi.getState().openMenu({ x: e.clientX, y: e.clientY, items: menu() });
        }}
      >
        <span className="truncate">{title}</span>
        {onAdd && (
          <button className="sb-title-btn" onClick={(e) => (e.stopPropagation(), onAdd(e))} title={t("Pin a folder or add a section")} aria-label={t("Pin a folder or add a section")}>
            <Plus size={13} />
          </button>
        )}
        <ChevronRight size={12} className={`sb-chevron${collapsed ? "" : " open"}`} />
      </div>
      <div className={`sb-items${collapsed ? " collapsed" : ""}`} inert={collapsed}><div className="sb-content">{children}</div></div>
    </div>
  );
}

/** One size and one line weight for every icon of the sidebar. */
const ICON = { size: 18, strokeWidth: 1.7 };

const outlines: Record<Glyph, LucideIcon> = {
  home: House,
  desktop: PanelBottom,
  downloads: CircleArrowDown,
  documents: File,
  pictures: Image,
  music: Music,
  videos: Film,
  screenshots: Camera,
  contacts: Contact,
  favorites: Star,
  links: Link,
  games: Gamepad2,
  searches: Search,
  cloud: Cloud,
  objects3d: Box,
  link: SquareArrowOutUpRight,
};

/** Outlines in the accent colour (a folder with its own colour keeps it), or, when the settings say so,
 *  the coloured symbols of known folders and the folders themselves. */
function LinkIcon({ path, knownId }: { path: string; knownId?: string }) {
  const color = useFolderColor(path);
  const style = useSettings((s) => s.sidebarIcons);
  const glyph = (knownId as Glyph | undefined) ?? folderGlyphOf(path);
  if (style === "accent") {
    const Outline = (glyph && outlines[glyph]) || Folder;
    return <Outline {...ICON} color={color} />;
  }
  if (glyph && glyph !== "link" && glyphColors[glyph]) return <FolderSymbol glyph={glyph} size={17} />;
  return <FolderIcon size={17} color={color} />;
}

const DriveIcon = ({ kind }: { kind: string }) =>
  kind === "removable" ? <Usb {...ICON} /> : kind === "network" ? <Server {...ICON} /> : kind === "optical" ? <Disc3 {...ICON} /> : <HardDrive {...ICON} />;

export function Sidebar() {
  const favorites = useSettings((s) => s.favorites);
  const sections = useSettings((s) => s.sections);
  const set = useSettings((s) => s.set);
  const drives = useSystem((s) => s.drives);
  const devices = useSystem((s) => s.devices);
  useSystem((s) => s.known); // the folders of the user resolve once it is there
  const slot = useLinkSlot((s) => s.slot);
  const quickOpenKey = useSettings((s) => s.quickOpenKey);
  const savedOrder = useSettings((s) => s.sidebarOrder);
  const order = sectionOrder(savedOrder, sections);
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
      { id: "remove", label: t("Unpin from Sidebar"), run: () => unpin(link.id) },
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

  /** Up, down: the same as dragging the title, from the keyboard and for those who look in the menu. */
  const sectionMenu = (id: string, own: MenuItem[] = []): MenuItem[] => {
    const at = order.indexOf(id);
    return [
      ...own,
      ...(own.length ? [{ id: "s1", label: "", separator: true }] : []),
      { id: "up", label: t("Move Up"), disabled: at === 0, run: () => moveSection(id, at - 1) },
      { id: "down", label: t("Move Down"), disabled: at === order.length - 1, run: () => moveSection(id, at + 1) },
      { id: "s2", label: "", separator: true },
      { id: "new", label: t("New Section…"), run: () => void newSidebarSection() },
    ];
  };
  const pinCurrent = (list: string): MenuItem => ({ id: "pin", label: isVirtual(current) ? t("Pin This Folder") : t("Pin “{name}”", { name: labelForPath(current) ?? basename(current) }), disabled: isVirtual(current) || !!(list === "favorites" ? favorites : (sections.find((s) => s.id === list)?.items ?? [])).find((l) => l.id === pinnedLink(current)?.id), run: () => void pinToSidebar([current], { list, before: null }) });
  const customMenu = (sec: SidebarSection) =>
    sectionMenu(sec.id, [
      pinCurrent(sec.id),
      { id: "rename", label: t("Rename Section…"), run: async () => { const name = await promptDialog({ title: t("Rename Section"), value: sec.title, confirmLabel: t("Rename") }); if (name) set({ sections: useSettings.getState().sections.map((s) => (s.id === sec.id ? { ...s, title: name } : s)) }); } },
      { id: "remove", label: t("Remove Section"), danger: true, run: () => set({ sections: useSettings.getState().sections.filter((s) => s.id !== sec.id) }) },
    ]);
  /** "+" beside the title */
  const addMenu = (list: string) => (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    openMenu({ x: r.left, y: r.bottom + 4, items: [pinCurrent(list), { id: "new", label: t("New Section…"), run: () => void newSidebarSection() }] });
  };

  /** The pinned folders of a list, with the line where a dragged one would go. */
  const links = (list: SidebarLink[], sectionId: string | null) => {
    const shown = list.filter((l) => resolveLink(l.path));
    const at = slot?.list === (sectionId ?? "favorites") ? slot : null;
    if (!shown.length) return <div className={`sb-empty${at ? " drop-into" : ""}`}>{t("Drag folders here")}</div>;
    return shown.map((l, i) => renderLink(l, sectionId, at?.before === l.id ? "before" : at && !at.before && i === shown.length - 1 ? "after" : ""));
  };

  const renderLink = (l: SidebarLink, sectionId: string | null, drop: "" | "before" | "after") => {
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
        onContext={linkMenu(l, sectionId)}
        link={l}
        drop={drop}
      />
    );
  };

  const parts: Record<string, () => ReactNode> = {
    favorites: () => (
      <Section id="favorites" key="favorites" title={t("Favorites")} onAdd={addMenu("favorites")} menu={() => sectionMenu("favorites", [pinCurrent("favorites")])} links>
        {links(favorites, null)}
      </Section>
    ),
    locations: () => (
      <Section id="locations" key="locations" title={t("Locations")} menu={() => sectionMenu("locations")} plain>
        {drives.map((d) => (
          <Row
            key={d.path}
            label={d.label ? `${d.label} (${d.letter}:)` : `${d.kind === "fixed" ? t("Local Disk") : d.kind === "removable" ? t("USB Drive") : d.kind === "network" ? t("Network Drive") : t("Drive")} (${d.letter}:)`}
            path={d.path}
            active={samePath(current, d.path)}
            icon={<DriveIcon kind={d.kind} />}
            trailing={
              <>
                {d.ready && d.total > 0 && (
                  <span className={`sb-meter${d.free / d.total <= 0.1 ? " critical" : d.free / d.total <= 0.2 ? " warning" : ""}`} title={t("{free} free of {total}", { free: formatSize(d.free), total: formatSize(d.total) })}>
                    <i style={{ width: `${Math.round((1 - d.free / d.total) * 100)}%` }} />
                  </span>
                )}
                {canEject(d) && (
                  <button
                    className="sb-eject"
                    title={t("Eject")}
                    aria-label={t("Eject")}
                    onClick={(e) => {
                      e.stopPropagation();
                      void ejectDrive(d);
                    }}
                  >
                    <EjectGlyph />
                  </button>
                )}
              </>
            }
            onContext={(e) => {
              e.preventDefault();
              openMenu({
                x: e.clientX,
                y: e.clientY,
                items: [
                  { id: "open", label: t("Open"), run: () => navigate(d.path) },
                  { id: "tab", label: t("Open in New Tab"), run: () => useWorkspace.getState().newTab(useWorkspace.getState().activePane, d.path) },
                  { id: "s", label: "", separator: true },
                  ...(canEject(d) ? [{ id: "eject", label: t("Eject"), run: () => void ejectDrive(d) }] : []),
                  { id: "props", label: t("Properties"), run: () => api.properties(d.path).catch((err) => reportError(err)) },
                ],
              });
            }}
          />
        ))}
        {devices.map((d) => (
          <Row key={d.id} label={d.name} path={shellPath(d.id)} active={current === shellPath(d.id)} icon={<Smartphone {...ICON} />} />
        ))}
        <Row label={t("Network")} path={VIRTUAL.network} active={current === VIRTUAL.network} icon={<Network {...ICON} />} />
        <Row
          label={t("Recycle Bin")}
          path={VIRTUAL.recycle}
          active={current === VIRTUAL.recycle}
          icon={<Trash2 {...ICON} />}
          trailing={binCount > 0 ? <span className="sb-badge">{binCount > 999 ? "999+" : binCount}</span> : null}
        />
      </Section>
    ),
    tags: () => (
      <Section id="tags" key="tags" title={t("Tags")} menu={() => sectionMenu("tags")}>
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
    ),
  };
  const own = (id: string) => {
    const sec = sections.find((s) => s.id === id);
    return (
      sec && (
        <Section id={id} key={id} title={sec.title} onAdd={addMenu(id)} menu={() => customMenu(sec)} links>
          {links(sec.items, id)}
        </Section>
      )
    );
  };

  return (
    <nav className="sidebar" aria-label={t("Sidebar")}>
      <div className="sb-drag" data-tauri-drag-region>
        <button className="sb-tool" onClick={() => useUi.getState().set({ paletteOpen: true })} title={`${t("Quick open")} (${comboLabel(quickOpenKey)})`}>
          <SquareTerminal size={17} strokeWidth={1.7} />
        </button>
        <button className="sb-tool" onClick={() => useUi.getState().set({ settingsOpen: true })} title={t("Settings (Ctrl+,)")}>
          <Settings2 size={17} strokeWidth={1.7} />
        </button>
        <button className="sb-tool" onClick={() => set({ sidebarVisible: false })} title={t("Toggle sidebar (Ctrl+Alt+S)")}>
          <PanelLeft size={18} strokeWidth={1.6} />
        </button>
      </div>
      <div
        className="sb-scroll"
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          openMenu({ x: e.clientX, y: e.clientY, items: [pinCurrent("favorites"), { id: "new", label: t("New Section…"), run: () => void newSidebarSection() }] });
        }}
      >
        <div className="sb-section sb-top">
          <Row label={t("Recent")} path={VIRTUAL.recent} active={current === VIRTUAL.recent} icon={<Clock {...ICON} />} />
          <Row label={t("This PC")} path={VIRTUAL.thisPC} active={current === VIRTUAL.thisPC} icon={<Monitor {...ICON} />} />
        </div>
        {order.map((id) => parts[id]?.() ?? own(id))}
      </div>
    </nav>
  );
}
