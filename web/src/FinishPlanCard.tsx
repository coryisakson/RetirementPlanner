import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { deleteWizardDraft, getWizardDraft } from "./api";
import { plainError } from "./errors";
import { relativeTime, when } from "./format";
import { DELETE_UNFINISHED, WIZARD_STEPS, clearDraft } from "./wizardDraft";

/** Home's "Finish your new plan" card (UX I-S6, owner decision D2): the guided new plan left
 * unfinished on the server, with its step, Continue (back into the wizard) and Delete. */
export default function FinishPlanCard() {
  const client = useQueryClient();
  const draft = useQuery({ queryKey: ["wizard-draft"], queryFn: getWizardDraft, retry: false });
  const remove = useMutation({
    mutationFn: deleteWizardDraft,
    onSuccess: async () => {
      clearDraft(); // this browser's copy too, or the wizard would bring it back
      await client.invalidateQueries({ queryKey: ["wizard-draft"] });
    },
  });
  const d = draft.data;
  if (!d) return null;
  const step = Math.min(Math.max(d.step, 0), WIZARD_STEPS.length - 1);
  return (
    <section className="resume-card finish-card" aria-labelledby="finish-caption">
      <div className="resume-body">
        <h3 id="finish-caption">Finish your new plan</h3>
        <p className="resume-title" title={d.scenario.name}>
          {d.scenario.name || "New plan"}
        </p>
        <p className="muted">
          Step {step + 1} of {WIZARD_STEPS.length}: {WIZARD_STEPS[step].title} · saved{" "}
          <time dateTime={d.updated_at} title={when(d.updated_at)}>
            {relativeTime(d.updated_at)}
          </time>
        </p>
        {remove.error && (
          <p role="alert" className="error">
            Could not delete it: {plainError(remove.error)}
          </p>
        )}
      </div>
      <div className="resume-actions">
        <a className="button" href="#/new">
          Continue
        </a>
        <button
          type="button"
          className="secondary"
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm(DELETE_UNFINISHED)) remove.mutate();
          }}
        >
          Delete
        </button>
      </div>
    </section>
  );
}
