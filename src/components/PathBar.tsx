import { ChevronRight, Clock, HardDrive, Monitor, Network, Tag, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { navigate } from "../actions";
import { t } from "../i18n";
import { crumbs, isVirtual, samePath, VIRTUAL } from "../lib/path";
import type { FileItem } from "../state/listing";
import { labelForPath } from "../state/system";
import { ui, useUi } from "../state/ui";
import { useWorkspace, type PaneId } from "../state/workspace";
import { FileIcon, FolderIcon, useFolderColor } from "./FileIcon";

function StepIcon({ path }: { path: string }) {
  const color = useFolderColor(path);
  if (path === VIRTUAL.thisPC) return <Monitor size={13} />;
  if (path === VIRTUAL.recent) return <Clock size={13} />;
  if (path === VIRTUAL.network) return <Network size={13} />;
  if (path === VIRTUAL.recycle) return <Trash2 size={13} />;
  if (path.startsWith("::tag:")) return <Tag size={13} />;
  if (/^[a-z]:\\?$/i.test(path)) return <HardDrive size={13} />;
  return <FolderIcon size={15} color={color} />;
}

/**
 * Where the pane is, at the bottom of it: every folder of the path is a button and takes files. With one
 * item selected the path goes on to that item (search results and folders opened in place lie deeper).
 * A press on the free space beside it edits the path.
 */
export function PathBar({ pane, path, selected }: { pane: PaneId; path: string; selected?: FileItem }) {
  const openMenu = useUi((s) => s.openMenu);
  const list = crumbs(selected && !isVirtual(selected.path) ? selected.path : path, labelForPath);
  const trail = useRef<HTMLDivElement>(null);
  // when the trail is too long, its first folders move into a "…" menu
  useLayoutEffect(() => {
    const el = trail.current;
    if (!el) return;
    const fit = () => {
      const [more, ...steps] = [...el.querySelectorAll<HTMLElement>(".crumb-wrap")];
      more.hidden = true;
      for (const s of steps) s.hidden = false;
      for (let i = 0; i < steps.length - 1 && el.scrollWidth > el.clientWidth; i++) {
        more.hidden = false;
        steps[i].hidden = true;
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [path, selected?.path]);
  const edit = () => {
    useWorkspace.getState().setActivePane(pane);
    ui().set({ focusAddress: Date.now() });
  };
  return (
    <div ref={trail} className="pathbar" role="navigation" aria-label={t("Path")}>
      <span className="crumb-wrap" hidden>
        <button
          className="crumb"
          aria-label={t("Show the folders above")}
          title={t("Show the folders above")}
          onClick={(e) => {
            const steps = [...trail.current!.querySelectorAll<HTMLElement>(".crumb-wrap")].slice(1);
            const r = e.currentTarget.getBoundingClientRect();
            const items = list.filter((_, i) => steps[i]?.hidden).reverse().map((c) => ({ id: c.path, label: c.label, run: () => navigate(c.path, pane) }));
            openMenu({ x: r.left, y: r.top - 8, items });
          }}
        >
          …
        </button>
      </span>
      {list.map((c, i) => {
        const item = selected && samePath(c.path, selected.path) ? selected : undefined;
        return (
          <span key={c.path} className="crumb-wrap">
            {i > 0 && <ChevronRight size={11} className="crumb-sep" />}
            {item ? (
              <span className="crumb item">
                <FileIcon item={item} size={15} />
                <span className="truncate">{c.label}</span>
              </span>
            ) : (
              <button
                data-drop-path={isVirtual(c.path) ? undefined : c.path}
                className="crumb"
                title={isVirtual(c.path) ? undefined : c.path}
                onClick={() => navigate(c.path, pane)}
                onAuxClick={(e) => e.button === 1 && useWorkspace.getState().newTab(pane, c.path, { background: true })}
              >
                <StepIcon path={c.path} />
                <span className="truncate">{c.label}</span>
              </button>
            )}
          </span>
        );
      })}
      <span className="crumb-fill" onClick={edit} title={t("Click to type a path (Ctrl+L)")} />
    </div>
  );
}
