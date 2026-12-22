import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { comboKeys, comboOf, comboProblem } from "../lib/keys";

import { t } from "../i18n";

/** Shows a key combination; a press on it waits for the new one. Escape leaves it as it was. */
export function KeyField({ value, standard, onChange, label }: { value: string; standard: string; onChange: (combo: string) => void; label: string }) {
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting) return;
    // before anything else in the window: these keys must not do what they usually do
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape") return setProblem(null), setWaiting(false);
      const combo = comboOf(e);
      if (!combo) return;
      const why = comboProblem(combo);
      setProblem(why);
      if (why) return;
      setWaiting(false);
      onChange(combo);
    };
    const stop = () => (setProblem(null), setWaiting(false));
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", stop);
    };
  }, [waiting, onChange]);
  return (
    <div className="key-field">
      {problem && <span className="key-problem small">{problem}</span>}
      {value !== standard && !waiting && (
        <button type="button" className="icon-btn small-btn" title={t("Back to the standard keys")} aria-label={t("Back to the standard keys")} onClick={() => (setProblem(null), onChange(standard))}>
          <RotateCcw size={13} />
        </button>
      )}
      <button
        type="button"
        className={`key-combo${waiting ? " waiting" : ""}`}
        aria-label={`${label}: ${comboKeys(value).join("+")}`}
        onClick={() => {
          setProblem(null);
          setWaiting(!waiting);
        }}
        onBlur={() => (setProblem(null), setWaiting(false))}
      >
        {waiting ? t("Press the keys…") : comboKeys(value).map((k, i) => <kbd key={i}>{k}</kbd>)}
      </button>
    </div>
  );
}
