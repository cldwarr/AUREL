import { Check, ChevronRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useUi, type MenuItem } from "../state/ui";

/** `left`: for a submenu, where its right edge goes when there is no room on the right. */
function MenuList({ items, x, y, left, onClose, depth = 0 }: { items: MenuItem[]; x: number; y: number; left?: number; onClose: () => void; depth?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y, ready: false });
  const [active, setActive] = useState(() => items.findIndex((i) => i.selected));
  // in a row of buttons: the one the arrow keys are on
  const [button, setButton] = useState(0);
  const [sub, setSub] = useState<{ index: number; x: number; y: number; left: number } | null>(null);
  const subTimer = useRef<number>(undefined);

  // keep the menu inside the window (flip like a native menu)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // the layout size: the opening animation scales what getBoundingClientRect reports
    const r = { width: el.offsetWidth, height: el.offsetHeight };
    let nx = x;
    let ny = y;
    if (nx + r.width > window.innerWidth - 6) nx = left !== undefined ? left - r.width : window.innerWidth - r.width - 6;
    if (ny + r.height > window.innerHeight - 6) ny = Math.max(6, window.innerHeight - r.height - 6);
    setPos({ x: Math.max(6, nx), y: ny, ready: true });
  }, [x, y, left]);

  const enabled = (i: number) => items[i] && !items[i].separator && !items[i].disabled && !items[i].swatches;

  const openSub = (i: number) => {
    const el = ref.current?.querySelector<HTMLElement>(`[data-index="${i}"]`);
    if (!el || !items[i].submenu) return;
    const r = el.getBoundingClientRect();
    setSub({ index: i, x: r.right - 2, y: r.top - 5, left: r.left + 2 });
  };

  useEffect(() => {
    if (depth > 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // only the menu closes, not the dialog under it
        e.stopImmediatePropagation();
        return onClose();
      }
      if (e.key === "Tab") return onClose();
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
        setButton(0);
      } else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && items[active]?.buttons) {
        const n = items[active].buttons.length;
        setButton((button + (e.key === "ArrowRight" ? 1 : n - 1)) % n);
      } else if (e.key === "ArrowRight" && active >= 0 && items[active].submenu) openSub(active);
      else if ((e.key === "Enter" || e.key === " ") && enabled(active)) {
        e.preventDefault();
        const it = items[active];
        if (it.submenu) openSub(active);
        else {
          const b = it.buttons?.[button];
          if (b?.disabled) return;
          onClose();
          (b ?? it).run?.();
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
      >
        {items.map((it, i) =>
          it.separator ? (
            <div key={it.id} className="menu-sep" role="separator" />
          ) : it.buttons ? (
            <div key={it.id} className="menu-buttons" role="group" onMouseLeave={() => setActive(-1)}>
              {it.buttons.map((b, n) => (
                <button
                  key={b.id}
                  className={`menu-button${active === i && button === n ? " active" : ""}${b.danger ? " danger" : ""}`}
                  role="menuitem"
                  tabIndex={-1}
                  disabled={b.disabled}
                  title={b.title}
                  onMouseEnter={() => {
                    setActive(i);
                    setButton(n);
                    clearTimeout(subTimer.current);
                    setSub(null);
                  }}
                  onClick={() => {
                    onClose();
                    b.run();
                  }}
                >
                  <b.icon size={17} strokeWidth={1.7} />
                  <span>{b.label}</span>
                </button>
              ))}
            </div>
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
              role={it.selected === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={it.selected}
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
              <span className="menu-check">{(it.checked || it.selected) && <Check size={13} strokeWidth={2.4} />}</span>
              <span className="menu-label">{it.label}</span>
              {it.shortcut && <span className="menu-shortcut">{it.shortcut}</span>}
              {it.submenu && <ChevronRight size={13} className="menu-arrow" />}
            </div>
          ),
        )}
      </div>
      {sub && items[sub.index]?.submenu && <MenuList key={sub.index} items={items[sub.index].submenu!} x={sub.x} y={sub.y} left={sub.left} onClose={onClose} depth={depth + 1} />}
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
