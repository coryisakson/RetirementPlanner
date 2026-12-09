import { useState } from "react";
import type { Scenario } from "./api";
import ScenarioForm from "./ScenarioForm";
import { StrategyBar } from "./StrategyBar";

/** Test helper: the Active strategy bar and the input form editing one scenario, as on the plan
 * page. `onChange` sees every edit from either one. */
export function StrategyHarness({
  initial,
  onChange,
}: {
  initial: Scenario;
  onChange: (s: Scenario) => void;
}) {
  // The bar starts collapsed; its hidden controls cannot be found by role.
  useState(() => window.localStorage.setItem("rp.strategyBarOpen", "1"));
  const [scenario, setScenario] = useState(initial);
  const change = (s: Scenario) => {
    onChange(s);
    setScenario(s);
  };
  return (
    <>
      <StrategyBar
        scenario={scenario}
        onChange={change}
        result={undefined}
        real={false}
        onReal={() => {}}
        successRate={null}
        pins={[]}
        onPin={() => {}}
        onUnpin={() => {}}
        pinState={{ disabled: null, savesFirst: false, pending: false }}
      />
      <ScenarioForm scenario={scenario} onChange={change} />
    </>
  );
}
