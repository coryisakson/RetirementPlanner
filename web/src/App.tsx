import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { fetchHealth } from "./api";
import PlansPage from "./PlansPage";
import ProjectionPage from "./ProjectionPage";

export const DISCLAIMER =
  "Results are estimates for planning, not tax advice. Check decisions with a tax professional.";

function HealthStatus() {
  const { data, error, isPending } = useQuery({ queryKey: ["health"], queryFn: fetchHealth });
  if (isPending) return <p data-testid="health">Checking server…</p>;
  if (error) return <p data-testid="health">Server unreachable: {error.message}</p>;
  return (
    <p data-testid="health">
      Server: {data.status} (engine {data.engine_version})
    </p>
  );
}

/** `#/plans/3` opens plan 3; anything else is the plans list. The hash survives a reload. */
function planFromHash(hash: string): number | null {
  const m = /^#\/plans\/(\d+)$/.exec(hash);
  return m ? Number(m[1]) : null;
}

function useHashPlan(): [number | null, (id: number | null) => void] {
  const [planId, setPlanId] = useState(() => planFromHash(window.location.hash));
  useEffect(() => {
    const onHash = () => setPlanId(planFromHash(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = (id: number | null) => {
    window.location.hash = id === null ? "#/" : `#/plans/${id}`;
    setPlanId(id);
  };
  return [planId, go];
}

export default function App() {
  const [planId, go] = useHashPlan();
  return (
    <div className="layout">
      <header>
        <h1>Retirement &amp; Tax Planner</h1>
        <HealthStatus />
      </header>
      <main>
        {planId === null ? (
          <>
            <h2 className="page-title">Plans</h2>
            <PlansPage onOpen={go} />
          </>
        ) : (
          <>
            <nav>
              <a
                href="#/"
                onClick={(e) => {
                  e.preventDefault();
                  go(null);
                }}
              >
                ← All plans
              </a>
            </nav>
            <ProjectionPage key={planId} planId={planId} />
          </>
        )}
      </main>
      <footer>{DISCLAIMER}</footer>
    </div>
  );
}
