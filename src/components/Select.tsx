import { ChevronDown } from "lucide-react";
import { useId, useRef } from "react";
import { useUi } from "../state/ui";

/**
 * A drop-down list. Its list is AUREL's own menu, so it is glass with the Liquid Glass look and follows
 * the theme with every other one; the popup of a native <select> is drawn by the system and can do neither.
 */
export function Select<T extends string | number>({ value, options, onChange, label, className = "", disabled }: { value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; label: string; className?: string; disabled?: boolean }) {
  const id = useId();
  const ref = useRef<HTMLButtonElement>(null);
  const open = useUi((s) => s.menu?.owner === id);
  // the press that closes an open list must not open it again
  const wasOpen = useRef(false);
  const show = () => {
    const r = ref.current!.getBoundingClientRect();
    useUi.getState().openMenu({
      owner: id,
      x: r.left,
      y: r.bottom + 6,
      items: options.map(([v, text]) => ({ id: String(v), label: text, selected: v === value, run: () => v !== value && onChange(v) })),
    });
  };
  return (
    <button
      ref={ref}
      type="button"
      className={`select ${className}`}
      title={label}
      aria-label={`${label}: ${options.find(([v]) => v === value)?.[1] ?? ""}`}
      aria-haspopup="menu"
      aria-expanded={open}
      disabled={disabled}
      onMouseDown={() => (wasOpen.current = open)}
      onClick={(e) => {
        if (e.detail === 0 || !wasOpen.current) show(); // detail 0: from the keyboard
        wasOpen.current = false;
      }}
      onKeyDown={(e) => {
        if (open || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
        e.preventDefault();
        show();
      }}
    >
      <span className="truncate">{options.find(([v]) => v === value)?.[1]}</span>
      <ChevronDown size={11} />
    </button>
  );
}
