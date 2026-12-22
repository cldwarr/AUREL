import type { ReactNode } from "react";

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
}

/** A segmented control. `slide`: the selection is a pill that moves over (options of one width). */
export function Segmented<T extends string>({ options, value, onChange, label, text, slide }: { options: readonly SegmentOption<T>[]; value: T; onChange: (value: T) => void; label: string; text?: boolean; slide?: boolean }) {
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
    <div className={`segmented${text ? " text" : ""}${slide ? " slide" : ""}`} role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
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
            <span className="seg-label">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** An on/off switch. */
export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" className={`switch${checked ? " on" : ""}`} role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}>
      <i />
    </button>
  );
}

/** A value on a range. */
export function Range({ value, min, max, step, onChange, label }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; label: string }) {
  return <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />;
}
