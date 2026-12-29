import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useScrollRegions } from "./scrollRegions";
import { fetchHealth } from "./api";
import ChatNotice, { ChatAutosaveToggle } from "./ChatNotice";
import ClaudeConnect from "./ClaudeConnect";
import ComparePage from "./ComparePage";
import { startEventStream } from "./events";
import LocationsPage from "./LocationsPage";
import { mayLeave, parsePlacesHash } from "./placesRoute";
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

/** The old `#/locations` link is the Places library's `#/places` (rewritten in place). */
function currentHash(): string {
  const h = window.location.hash;
  if (!h.startsWith("#/locations")) return h;
  const next = h.replace("#/locations", "#/places");
  window.history.replaceState(null, "", next);
  return next;
}

/** The page's hash. A page with unsaved text (the place editor) may refuse to be left: the
 * address then goes back to it. */
function useHash(): [string, (h: string) => void] {
  const [hash, setHash] = useState(currentHash);
  const shown = useRef(hash);
  useEffect(() => {
    const onHash = () => {
      const next = window.location.hash;
      if (next === shown.current) return;
      if (!mayLeave()) {
        window.history.pushState(null, "", shown.current);
        return;
      }
      shown.current = currentHash();
      setHash(shown.current);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = (h: string) => {
    window.location.hash = h;
    shown.current = window.location.hash;
    setHash(shown.current);
  };
  return [hash, go];
}

export default function App() {
  const [hash, goHash] = useHash();
  const planId = planFromHash(hash);
  const go = (id: number | null) => goHash(id === null ? "#/" : `#/plans/${id}`);
  const client = useQueryClient();
  useScrollRegions();
  // Chat edits and navigation requests reach the open page through the server's event stream.
  useEffect(() => startEventStream(client), [client]);
  const places = parsePlacesHash(hash);
  const compare = hash === "#/compare";
  const wizard = hash === "#/new";
  const health = useHealthLine();
  // A plan page has its own skip link (and main landmark target) inside ProjectionPage.
  const onPlanPage = !wizard && !compare && !places && planId !== null;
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
            <h2 className="page-title">Compare plans and versions</h2>
            <ComparePage />
          </>
        ) : places ? (
          <LocationsPage key={places.edit ?? ""} route={places} />
        ) : planId === null ? (
          <PlansPage onOpen={go} />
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
