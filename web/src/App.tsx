import { useQuery } from "@tanstack/react-query";
import { fetchHealth } from "./api";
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

export default function App() {
  return (
    <div className="layout">
      <header>
        <h1>Retirement &amp; Tax Planner</h1>
        <HealthStatus />
      </header>
      <main>
        <h2 className="page-title">Projection</h2>
        <ProjectionPage />
      </main>
      <footer>{DISCLAIMER}</footer>
    </div>
  );
}
