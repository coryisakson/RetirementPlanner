import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPlan, type Scenario } from "./api";
import { plainError } from "./errors";
import { useNumberBlocked } from "./NumberInput";

/** The one name for copying a plan or a version, wherever it is offered (input-screens.md §16). */
export const COPY_LABEL = "Make a copy";

/**
 * "Make a copy": asks for the new plan's name (inline, labelled, default "Copy of <name>") and
 * creates a plan whose version 1 is `getScenario()`. The scenario is sent as the raw JSON it was
 * read as, with only `name` replaced, so fields the form does not show yet survive the copy.
 * Nothing is created on the source plan: no version, no draft change. With `discardHere`, the
 * form says the unsaved changes go into the copy and offers to discard them on this plan.
 */
export default function CopyToNewPlan({
  ariaLabel,
  defaultName,
  getScenario,
  copiedFrom,
  note,
  discardHere,
  onCreated,
}: {
  ariaLabel?: string;
  defaultName: string;
  getScenario: () => Promise<Scenario> | Scenario;
  copiedFrom: { plan_id: number; version: number };
  note?: string;
  /** Set while this plan has unsaved changes: drops them here once the copy exists. */
  discardHere?: () => Promise<unknown>;
  onCreated: (planId: number) => void;
}) {
  const client = useQueryClient();
  const blocked = useNumberBlocked();
  const [asking, setAsking] = useState(false);
  const [name, setName] = useState(defaultName);
  const [discard, setDiscard] = useState(false);
  const create = useMutation({
    mutationFn: async (newName: string) => {
      const scenario = await getScenario();
      const plan = await createPlan(
        newName,
        { ...scenario, name: newName },
        { note: note?.trim() || undefined, copied_from: copiedFrom },
      );
      if (discard && discardHere) await discardHere();
      return plan;
    },
    onSuccess: async (plan) => {
      setAsking(false);
      await client.invalidateQueries({ queryKey: ["plans"] });
      onCreated(plan.id);
    },
  });

  if (!asking) {
    return (
      <button
        type="button"
        className="secondary"
        aria-label={ariaLabel}
        disabled={blocked}
        onClick={() => {
          setName(defaultName);
          setDiscard(false);
          create.reset();
          setAsking(true);
        }}
      >
        {COPY_LABEL}
      </button>
    );
  }
  return (
    <div className="copy-form" role="group" aria-label={COPY_LABEL}>
      <label className="copy-name">
        <span>Name of the new plan</span>
        <input
          value={name}
          maxLength={200}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              // Always taken: the box can sit inside the Save form, where an Enter let through
              // (empty name, copy already running) would save a version instead.
              e.preventDefault();
              if (name.trim() && !blocked && !create.isPending) create.mutate(name.trim());
            }
            if (e.key === "Escape") setAsking(false);
          }}
        />
      </label>
      {discardHere && (
        <>
          <p className="muted small">
            Your unsaved changes go into the copy; this plan keeps them too.
          </p>
          <label className="check">
            <input
              type="checkbox"
              checked={discard}
              onChange={(e) => setDiscard(e.target.checked)}
            />
            Discard them from this plan
          </label>
        </>
      )}
      <div className="copy-actions">
        <button
          type="button"
          disabled={!name.trim() || blocked || create.isPending}
          onClick={() => create.mutate(name.trim())}
        >
          {create.isPending ? "Creating…" : "Create copy"}
        </button>
        <button type="button" className="secondary" onClick={() => setAsking(false)}>
          Cancel
        </button>
      </div>
      {create.error && (
        <span role="alert" className="error">
          {plainError(create.error)}
        </span>
      )}
    </div>
  );
}
