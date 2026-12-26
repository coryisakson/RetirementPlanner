import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useScrollRegions } from "./scrollRegions";
import { fetchHealth } from "./api";
import ChatNotice, { ChatAutosaveToggle } from "./ChatNotice";
import ClaudeConnect from "./ClaudeConnect";
import ComparePage from "./ComparePage";
import { startEventStream } from "./events";
import LocationsPage from "./LocationsPage";
import PlansPage from "./PlansPage";
import ProjectionPage from "./ProjectionPage";
import UpdateBanner, { UpdateSettingsToggle } from "./UpdateBanner";
import Wizard from "./Wizard";
import VersionLine from "./VersionLine";

export const DISCLAIMER =
  "Results are estimates for planning, not tax advice. Check decisions with a tax professional.";

/** The server line is developer noise while healthy, so it lives in the footer; the header shows
 * it only when the server is unreachable or reports a status other than ok. */
function useHealthLine(): { text: string; ok: boolean } {
  const { data, error, isPending } = useQuery({ queryKey: ["health"], queryFn: fetchHealth });
  if (isPending) return { text: "Checking server…", ok: true };
  if (error) return { text: `Server unreachable: ${error.message}`, ok: false };
  return {
    text: `Server: ${data.status} (engine ${data.engine_version})`,
    ok: data.status === "ok",
  };
}

/** `#/plans/3` opens plan 3 (`?in=…&out=…` after it selects the tabs); anything else is the plans
 * list. The hash survives a reload. */
function planFromHash(hash: string): number | null {
  const m = /^#\/plans\/(\d+)(?:\?.*)?$/.exec(hash);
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

function useHashIs(page: string): boolean {
  const [on, setOn] = useState(() => window.location.hash === page);
  useEffect(() => {
    const onHash = () => setOn(window.location.hash === page);
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [page]);
  return on;
}

export default function App() {
  const [planId, go] = useHashPlan();
  const client = useQueryClient();
  useScrollRegions();
  // Chat edits and navigation requests reach the open page through the server's event stream.
  useEffect(() => startEventStream(client), [client]);
  const locations = useHashIs("#/locations");
  const compare = useHashIs("#/compare");
  const wizard = useHashIs("#/new");
  const health = useHealthLine();
  // A plan page has its own skip link (and main landmark target) inside ProjectionPage.
  const onPlanPage = !wizard && !compare && !locations && planId !== null;
  return (
    <div className="layout">
      {/* First child, before the app title: the fixed overview header covers the top of the
          document, so the offset must come before everything else in the flow. */}
      {onPlanPage && <div className="overview-spacer" aria-hidden="true" />}
      {!onPlanPage && (
        <button
          type="button"
          className="skip-link"
          onClick={() => document.getElementById("app-main")?.focus()}
        >
          Skip to content
        </button>
      )}
      <header className={onPlanPage ? "app-header compact" : "app-header"}>
        <h1 className="app-wordmark">Retirement &amp; Tax Planner</h1>
        {!health.ok && (
          <p data-testid="health-alert" role="alert" className="health-alert">
            {health.text}
          </p>
        )}
        <UpdateBanner />
      </header>
      <main id="app-main" tabIndex={-1}>
        {wizard ? (
          <Wizard
            onCancel={() => {
              window.location.hash = "#/";
            }}
            onCreated={go}
          />
        ) : compare ? (
          <>
            <nav>
              <a href="#/">← All plans</a>
            </nav>
            <h2 className="page-title">Compare scenarios</h2>
            <ComparePage />
          </>
        ) : locations ? (
          <>
            <nav>
              <a href="#/">← All plans</a>
            </nav>
            <h2 className="page-title">Location profiles</h2>
            <LocationsPage />
          </>
        ) : planId === null ? (
          <>
            <h2 className="page-title">Plans</h2>
            <nav>
              <a href="#/locations">Location profiles</a> ·{" "}
              <a href="#/compare">Compare scenarios</a>
            </nav>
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
            <ProjectionPage key={planId} planId={planId} onOpenPlan={go} />
          </>
        )}
      </main>
      <ChatNotice />
      <footer>
        {DISCLAIMER}
        {health.ok && (
          <span data-testid="health" className="health-line">
            {health.text}
          </span>
        )}
        <VersionLine />
        <UpdateSettingsToggle />
        <ChatAutosaveToggle />
        <ClaudeConnect />
      </footer>
    </div>
  );
}
