import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPlan, type Scenario } from "./api";
import { plainError } from "./errors";
import { useNumberBlocked } from "./NumberInput";

/**
 * A button that asks for a new plan's name (inline, default "Copy of <name>") and creates a plan
 * whose version 1 is `getScenario()`. The scenario is sent as the raw JSON it was read as, with
 * only `name` replaced, so fields the form does not show yet survive the copy. Nothing is
 * created on the source plan: no version, no draft change.
 */
export default function CopyToNewPlan({
  label,
  ariaLabel,
  defaultName,
  getScenario,
  copiedFrom,
  note,
  onCreated,
}: {
  label: string;
  ariaLabel?: string;
  defaultName: string;
  getScenario: () => Promise<Scenario> | Scenario;
  copiedFrom: { plan_id: number; version: number };
  note?: string;
  onCreated: (planId: number) => void;
}) {
  const client = useQueryClient();
  const blocked = useNumberBlocked();
  const [asking, setAsking] = useState(false);
  const [name, setName] = useState(defaultName);
  const create = useMutation({
    mutationFn: async (newName: string) => {
      const scenario = await getScenario();
      return createPlan(
        newName,
        { ...scenario, name: newName },
        { note: note?.trim() || undefined, copied_from: copiedFrom },
      );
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
          create.reset();
          setAsking(true);
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <span className="copy-form inline" role="group" aria-label="Copy to a new plan">
      <input
        aria-label="Name for the new plan"
        value={name}
        maxLength={200}
        autoFocus
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && name.trim() && !blocked && !create.isPending) {
            e.preventDefault();
            create.mutate(name.trim());
          }
          if (e.key === "Escape") setAsking(false);
        }}
      />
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
      {create.error && (
        <span role="alert" className="error">
          {plainError(create.error)}
        </span>
      )}
    </span>
  );
}
