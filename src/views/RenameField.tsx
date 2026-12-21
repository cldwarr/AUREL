import { useEffect, useRef, useState } from "react";
import { commitRename } from "../actions";
import type { FileItem } from "../state/listing";
import { useUi } from "../state/ui";

/** Inline rename editor. Selects the name without its extension, like Finder/Explorer. */
export function RenameField({ tabId, item, multiline }: { tabId: string; item: FileItem; multiline?: boolean }) {
  const [value, setValue] = useState(item.name);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const done = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const dot = item.isDir ? -1 : item.name.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : item.name.length);
  }, [item]);

  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit) void commitRename(tabId, item, value);
    else useUi.getState().set({ renaming: null });
  };

  const props = {
    ref,
    className: `rename-field${multiline ? " multiline" : ""}`,
    value,
    spellCheck: false,
    onChange: (e: React.ChangeEvent<HTMLInputElement & HTMLTextAreaElement>) => setValue(e.target.value.replace(/[\r\n]/g, "")),
    onBlur: () => finish(true),
    onMouseDown: (e: React.MouseEvent) => e.stopPropagation(),
    onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
    onKeyDown: (e: React.KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") finish(false);
    },
  };
  return multiline ? <textarea rows={2} {...props} /> : <input {...props} />;
}
