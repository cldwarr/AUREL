import { ExternalLink, X } from "lucide-react";
import { openItem } from "../actions";
import { kindLabel } from "../lib/filetypes";
import { formatSize } from "../lib/format";
import { useSelection } from "../state/selection";
import { useUi } from "../state/ui";
import { visibleOf } from "../state/view";
import { useWorkspace } from "../state/workspace";
import { isMarkdown, MarkdownSwitch, Preview } from "./Preview";

import { t } from "../i18n";
/** Space-bar preview overlay. Arrow keys keep moving the selection in the view underneath. */
export function QuickLook() {
  const open = useUi((s) => s.quickLook);
  const set = useUi((s) => s.set);
  const tabId = useWorkspace((s) => s.panes[s.activePane].active);
  const sel = useSelection((s) => s.byTab[tabId]);
  if (!open || !sel) return null;
  const items = visibleOf(tabId);
  const item = items.find((i) => i.path === sel.focus) ?? items.find((i) => sel.selected.has(i.path));
  if (!item) return null;
  const close = () => set({ quickLook: false });
  const index = items.indexOf(item);
  return (
    <div className="ql-scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="ql" role="dialog" aria-label={t("Quick Look: {name}", { name: item.name })}>
        <div className="ql-bar">
          <button className="icon-btn" onClick={close} title={t("Close (Space)")}>
            <X size={15} />
          </button>
          <div className="ql-title grow">
            <span className="truncate">{item.name}</span>
            <span className="muted tnum small">
              {kindLabel(item.ext, item.isDir, item.link)}
              {!item.isDir && ` · ${formatSize(item.size)}`} · {t("{n} of {total}", { n: index + 1, total: items.length })}
            </span>
          </div>
          {isMarkdown(item) && <MarkdownSwitch />}
          <button className="btn subtle" onClick={() => (close(), openItem(item))}>
            <ExternalLink size={13} />{" "}{t("Open")}
          </button>
        </div>
        <div className={`ql-body${isMarkdown(item) ? " page" : ""}`} key={item.path}>
          <Preview item={item} large autoplay bar />
        </div>
      </div>
    </div>
  );
}
