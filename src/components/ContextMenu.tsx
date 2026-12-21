import { Check, ChevronRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useUi, type MenuItem } from "../state/ui";
import { Glass } from "./liquid/Glass";

function MenuList({ items, x, y, onClose, depth = 0 }: { items: MenuItem[]; x: number; y: number; onClose: () => void; depth?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y, ready: false });
  const [active, setActive] = useState(-1);
  const [sub, setSub] = useState<{ index: number; x: number; y: number } | null>(null);
  const subTimer = useRef<number>(undefined);

  // keep the menu inside the window (flip like a native menu)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let nx = x;
    let ny = y;
    if (nx + r.width > window.innerWidth - 6) nx = depth ? x - r.width - (ref.current?.parentElement?.offsetWidth ?? 0) : window.innerWidth - r.width - 6;
    if (ny + r.height > window.innerHeight - 6) ny = Math.max(6, window.innerHeight - r.height - 6);
    setPos({ x: Math.max(6, nx), y: ny, ready: true });
  }, [x, y, depth]);

  const enabled = (i: number) => items[i] && !items[i].separator && !items[i].disabled && !items[i].swatches;

  const openSub = (i: number) => {
    const el = ref.current?.querySelector<HTMLElement>(`[data-index="${i}"]`);
    if (!el || !items[i].submenu) return;
    const r = el.getBoundingClientRect();
    setSub({ index: i, x: r.right - 2, y: r.top - 5 });
  };

  useEffect(() => {
    if (depth > 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (sub) return; // submenu has its own handling via mouse; keep simple
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const d = e.key === "ArrowDown" ? 1 : -1;
        let i = active;
        for (let n = 0; n < items.length; n++) {
          i = (i + d + items.length) % items.length;
          if (enabled(i)) break;
        }
        setActive(i);
      } else if (e.key === "ArrowRight" && active >= 0 && items[active].submenu) openSub(active);
      else if (e.key === "Enter" && enabled(active)) {
        e.preventDefault();
        const it = items[active];
        if (it.submenu) openSub(active);
        else {
          onClose();
          it.run?.();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <div
        ref={ref}
        className="menu"
        style={{ left: pos.x, top: pos.y, opacity: pos.ready ? 1 : 0 }}
        role="menu"
        onMouseDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
        data-glass-host=""
      >
        <Glass look="panel" />
        {items.map((it, i) =>
          it.separator ? (
            <div key={it.id} className="menu-sep" role="separator" />
          ) : it.swatches ? (
            <div key={it.id} className="menu-swatches" role="group" aria-label={it.label} onMouseEnter={() => setActive(-1)}>
              <span className="menu-swatches-label">{it.label}</span>
              <span className="menu-swatches-row">
                {it.swatches.map((sw) => (
                  <button
                    key={sw.value ?? "none"}
                    className={`mswatch${sw.selected ? " selected" : ""}${sw.value === null ? " none" : ""}`}
                    style={{ background: sw.color }}
                    title={sw.label}
                    aria-label={sw.label}
                    onClick={() => {
                      onClose();
                      it.onSwatch?.(sw.value);
                    }}
                  />
                ))}
              </span>
            </div>
          ) : (
            <div
              key={it.id}
              data-index={i}
              className={`menu-item${it.disabled ? " disabled" : ""}${it.danger ? " danger" : ""}${active === i || sub?.index === i ? " active" : ""}`}
              role="menuitem"
              aria-disabled={it.disabled}
              onMouseEnter={() => {
                setActive(i);
                clearTimeout(subTimer.current);
                if (it.submenu) subTimer.current = window.setTimeout(() => openSub(i), 120);
                else subTimer.current = window.setTimeout(() => setSub(null), 150);
              }}
              onClick={() => {
                if (it.disabled) return;
                if (it.submenu) return openSub(i);
                onClose();
                it.run?.();
              }}
            >
              <span className="menu-check">{it.checked && <Check size={13} strokeWidth={2.4} />}</span>
              <span className="menu-label">{it.label}</span>
              {it.shortcut && <span className="menu-shortcut">{it.shortcut}</span>}
              {it.submenu && <ChevronRight size={13} className="menu-arrow" />}
            </div>
          ),
        )}
      </div>
      {sub && items[sub.index]?.submenu && <MenuList items={items[sub.index].submenu!} x={sub.x} y={sub.y} onClose={onClose} depth={depth + 1} />}
    </>
  );
}

export function ContextMenu() {
  const menu = useUi((s) => s.menu);
  const close = useUi((s) => s.closeMenu);
  useEffect(() => {
    if (!menu) return;
    const onDown = () => close();
    const onBlur = () => close();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onBlur);
    };
  }, [menu, close]);
  if (!menu) return null;
  return <MenuList key={`${menu.x},${menu.y}`} items={menu.items} x={menu.x} y={menu.y} onClose={close} />;
}
