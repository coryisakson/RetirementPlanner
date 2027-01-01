import { useState } from "react";
import type { ProjectionResult, Scenario } from "./api";
import { LocationPanel } from "./LocationPanel";
import ScenarioForm from "./ScenarioForm";

/** Test helper: the input form editing one scenario held in state, as on the plan page.
 * `onChange` sees every edit. */
export function FormHarness({
  initial,
  result,
  onChange,
  onIssues,
}: {
  initial: Scenario;
  result?: ProjectionResult;
  onChange?: (s: Scenario) => void;
  onIssues?: () => void;
}) {
  const [scenario, setScenario] = useState(initial);
  return (
    <ScenarioForm
      scenario={scenario}
      onChange={(s) => {
        onChange?.(s);
        setScenario(s);
      }}
      result={result}
      onIssues={onIssues}
    />
  );
}

/** Test helper: the where-you-live panel editing one scenario held in state. Every edit is pushed
 * onto `calls` and/or passed to `onScenario`. */
export function LocationHarness({
  start,
  calls,
  onScenario,
}: {
  start: Scenario;
  calls?: Scenario[];
  onScenario?: (s: Scenario) => void;
}) {
  const [s, setS] = useState(start);
  return (
    <LocationPanel
      scenario={s}
      onChange={(next) => {
        calls?.push(next);
        setS(next);
        onScenario?.(next);
      }}
    />
  );
}
