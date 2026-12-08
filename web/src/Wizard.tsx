import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { fetchSample, type Scenario } from "./api";
import { blankDraft, clearDraft, loadDraft, loadStep, saveDraft } from "./wizardDraft";

export const WIZARD_STEPS = [
  { id: "household", title: "About you" },
  { id: "accounts", title: "Accounts" },
  { id: "income", title: "Income and Social Security" },
  { id: "spending", title: "Spending" },
  { id: "assumptions", title: "Assumptions" },
  { id: "review", title: "Review and create" },
] as const;

const LAST = WIZARD_STEPS.length - 1;

/** The guided new-plan page (`#/new`): nothing is saved to the server until the last step. The
 * draft lives in state and in sessionStorage, so a reload keeps it. */
export default function Wizard({
  onCancel,
}: {
  onCancel: () => void;
  /** Called with the new plan's id once the last step has created it. */
  onCreated?: (id: number) => void;
}) {
  const sample = useQuery({ queryKey: ["sample"], queryFn: fetchSample });
  // The draft is the stored one, else the blank one built from the sample; the first edit
  // edits replace it.
  const [edited] = useState<Scenario | null>(loadDraft);
  const blank = useMemo(() => (sample.data ? blankDraft(sample.data) : null), [sample.data]);
  const draft = edited ?? blank;
  const [step, setStep] = useState(() => Math.min(loadStep(), LAST));
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  useEffect(() => {
    if (draft) saveDraft(draft, step);
  }, [draft, step]);
  useEffect(() => {
    if (moved.current) heading.current?.focus();
    moved.current = true;
  }, [step]);

  const cancel = () => {
    clearDraft();
    onCancel();
  };

  if (!draft) {
    return sample.error ? (
      <p role="alert" className="error">
        Could not load the starting values: {sample.error.message}
      </p>
    ) : (
      <p>Loading…</p>
    );
  }

  const current = WIZARD_STEPS[step];
  return (
    <div className="wizard">
      <h2 className="page-title">New plan</h2>
      <p>
        <progress
          max={WIZARD_STEPS.length}
          value={step + 1}
          aria-labelledby="wizard-progress-text"
        />{" "}
        <span id="wizard-progress-text">
          Step {step + 1} of {WIZARD_STEPS.length}
        </span>
      </p>
      <ol className="wizard-steps" aria-label="Steps">
        {WIZARD_STEPS.map((s, i) => (
          <li key={s.id} aria-current={i === step ? "step" : undefined}>
            <button type="button" className="link" onClick={() => setStep(i)}>
              {s.title}
            </button>
            {i === step && <span className="visually-hidden"> (current step)</span>}
          </li>
        ))}
      </ol>
      <section aria-labelledby="wizard-heading" className="wizard-step">
        <h3 id="wizard-heading" tabIndex={-1} ref={heading}>
          {current.title}
        </h3>
        <div data-step={current.id} />
      </section>
      <div className="actions wizard-nav">
        <button
          type="button"
          className="secondary"
          disabled={step === 0}
          onClick={() => setStep(step - 1)}
        >
          Back
        </button>
        {step < LAST && (
          <>
            <button type="button" onClick={() => setStep(step + 1)}>
              Next
            </button>
            <button type="button" className="secondary" onClick={() => setStep(step + 1)}>
              Skip this step
            </button>
            <button type="button" className="secondary" onClick={() => setStep(LAST)}>
              Skip to review
            </button>
          </>
        )}
        <button type="button" className="secondary" onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
