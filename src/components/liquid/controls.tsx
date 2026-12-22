import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { useGlassKit, useLook } from "./Glass";

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
}

/** A segmented control. With Liquid Glass its selection travels as a lens (GlassLens). `slide`: in a group that
 *  is glass itself the selection is a plain pill that moves over (options of one width). */
export function Segmented<T extends string>({ options, value, onChange, label, text, slide }: { options: readonly SegmentOption<T>[]; value: T; onChange: (value: T) => void; label: string; text?: boolean; slide?: boolean }) {
  const glass = useGlassKit();
  const kit = slide ? null : glass;
  const look = useLook((s) => s.n);
  const index = options.findIndex((o) => o.value === value);
  // one tab stop, arrow keys move the choice (the radio group pattern)
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const next = (index + step + options.length) % options.length;
    onChange(options[next].value);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <div className="seg-surface">
      <div className={`segmented${text ? " text" : ""}${slide ? " slide" : ""}`} role="radiogroup" aria-label={label} data-glass-host="" onKeyDown={onKeyDown}>
        {kit && <kit.GlassLens key={look} value={value} />}
        {slide && index >= 0 && <i aria-hidden className="seg-pill" style={{ transform: `translateX(${index * 100}%)` }} />}
        {options.map((o, i) => {
          const on = o.value === value;
          return (
            <button
              key={o.value}
              type="button"
              className={`seg${on ? " on" : ""}`}
              role="radio"
              aria-checked={on}
              tabIndex={on || (index < 0 && i === 0) ? 0 : -1}
              title={o.title}
              onClick={() => !on && onChange(o.value)}
            >
              {kit && on && <span aria-hidden data-glass-highlight="" className="seg-lens" />}
              <span className="seg-label">{o.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** An on/off switch; the kit's glass switch with Liquid Glass. */
export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  const kit = useGlassKit();
  if (kit) return <kit.Switch checked={checked} onChange={onChange} label="" size="sm" color={accentColor()} />;
  return (
    <button type="button" className={`switch${checked ? " on" : ""}`} role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}>
      <i />
    </button>
  );
}

/** A value on a range; the kit's glass slider with Liquid Glass. */
export function Range({ value, min, max, step, onChange, label }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; label: string }) {
  const kit = useGlassKit();
  if (kit)
    return (
      <div className="glass-range" role="group" aria-label={label}>
        <kit.RangeSlider value={value} min={min} max={max} step={step} onChange={onChange} label="" showValue={false} size="sm" color={accentColor()} lensScale={0.8} />
      </div>
    );
  return <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />;
}

/** The kit paints on a canvas and takes plain colours, not CSS variables. */
const accentColor = () => `rgb(${getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb").trim() || "10, 132, 255"})`;

const BUTTON = { inner: 0.15, rim: 0.7, rimWidth: 0.85 };

/** A dialog button (`.btn` classes give its colour); tinted glass in that colour with Liquid Glass. */
export const GlassBtn = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(function GlassBtn({ children, ...rest }, ref) {
  const kit = useGlassKit();
  return (
    <button ref={ref} type="button" data-glass-host="" {...rest}>
      {kit && <kit.GlassLayer material="tinted" optics={BUTTON} />}
      {children}
    </button>
  );
});
