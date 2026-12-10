import { useEffect, useId, useRef } from "react";
import { MODEL_LABELS, SPENDING_LABELS } from "./MonteCarloPanel";
import { CONVERSION_OPTIONS, WITHDRAWAL_OPTIONS } from "./StrategyPanel";
import { STRATEGY_GLOSSARY, type PickerId } from "./strategyGlossaryData";

/** The pickers of the Active strategy bar: heading, and every option as [value, label]. */
export const GLOSSARY_PICKERS: { id: PickerId; heading: string; options: [string, string][] }[] = [
  { id: "spending", heading: "Spending strategy", options: Object.entries(SPENDING_LABELS) },
  { id: "withdrawal", heading: "Withdrawal policy", options: WITHDRAWAL_OPTIONS },
  { id: "conversion", heading: "Roth conversion policy", options: CONVERSION_OPTIONS },
  { id: "market", heading: "Market model", options: Object.entries(MODEL_LABELS) },
  {
    id: "switches",
    heading: "Plan switches",
    options: [
      ["never_claim", "Never claim Social Security"],
      ["claim_early", "Claim at 62 and invest"],
      ["reinvest_surplus", "Reinvest surplus"],
      ["aca_cliff", "ACA cliff law scenario"],
    ],
  },
  {
    id: "dollars",
    heading: "Nominal and real dollars",
    options: [
      ["nominal", "Nominal"],
      ["real", "Real (start-year $)"],
    ],
  },
];

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** A modal dialog explaining every option of the four strategy pickers. Esc or Close dismisses it;
 * Tab stays inside it, and focus returns to the opener. It scrolls inside on small screens. */
export default function StrategyGlossary({
  selected,
  onClose,
}: {
  /** The option currently chosen in each picker, marked "Selected". */
  selected: Record<PickerId, string | string[]>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const headingId = useId();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => opener?.focus();
  }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !ref.current) return;
    const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === ref.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <div
      className="glossary-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        className="glossary"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="glossary-head">
          <h3 id={headingId}>Strategy glossary</h3>
          <button type="button" className="secondary" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="glossary-body">
          <p className="muted">
            What each choice in the Active strategy pickers means, in plain English. These are
            planning models, not advice.
          </p>
          {GLOSSARY_PICKERS.map(({ id, heading, options }) => (
            <section key={id} aria-label={heading}>
              <h4>{heading}</h4>
              <dl>
                {options.map(([value, label]) => {
                  const entry = (STRATEGY_GLOSSARY[id] as Record<string, { definition: string }>)[
                    value
                  ];
                  return (
                    <div key={value} data-option={`${id}.${value}`}>
                      <dt>
                        {label}
                        {[selected[id]].flat().includes(value) && (
                          <span className="glossary-selected"> Selected</span>
                        )}
                      </dt>
                      <dd>{entry?.definition}</dd>
                    </div>
                  );
                })}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
