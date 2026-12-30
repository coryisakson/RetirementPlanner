import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ApiError,
  DraftConflict,
  discardDraft,
  fetchCumulativeSocialSecurity,
  getPlan,
  getStrategyCatalog,
  getVersion,
  planExportUrl,
  restoreVersion,
  runProjection,
  runVersion,
  wasCached,
  saveDraft,
  saveVersion,
  undoPlan,
  type AccountPlan,
  type PlanDetail,
  type ProjectionResult,
  type Scenario,
  type VersionDetail,
} from "./api";
import { distinctBalances } from "./balanceFigures";
import { INCOME_TAX_LABEL, incomeTaxParts, lifetimeIncomeTax } from "./incomeTax";
import { personName, personNames } from "./labels";
import BalanceChart, { accountLabel } from "./BalanceChart";
import CliffChart from "./CliffChart";
import { Icon } from "./icons";
import IssuesPanel from "./IssuesPanel";
import {
  issuePrefix,
  pathLabel,
  projectionWarnings,
  type FieldIssue,
  type IssueRow,
} from "./issues";
import { barePath, plainError, serverIssue, validationErrors } from "./errors";
import { errorText, useNumberErrors } from "./numberErrors";
import { CapStrategyCompare } from "./ComparePage";
import CompareModes, {
  COMPARE_PART,
  compareModeOf,
  defaultCompareMode,
  type CompareMode,
} from "./CompareModes";
import CopyToNewPlan from "./CopyToNewPlan";
import ConversionChart from "./ConversionChart";
import { keepMine, mergeDraft, type DraftConflict as FieldConflict } from "./draftMerge";
import { describeReturnPath, money } from "./format";
import { StaleResultsNote } from "./NumberInput";
import { markChanged, snapshotFields } from "./highlightChanged";
import OverviewHeader from "./OverviewHeader";
import OverviewPage from "./OverviewPage";
import PlanSummary from "./PlanSummary";
import ProjectionStatus from "./ProjectionStatus";
import { FeieResults } from "./FeiePanel";
import { TimelineComparePanel } from "./LocationPanel";
import { revealPlace } from "./placesRoute";
import MonteCarloPanel from "./MonteCarloPanel";
import OptimizerPanel from "./OptimizerPanel";
import PageAnswer from "./PageAnswer";
import {
  cliffsAnswer,
  projectionAnswer,
  rothAnswer,
  waterfallAnswer,
  withdrawalsAnswer,
} from "./pageAnswers";
import RecommendationsPanel from "./RecommendationsPanel";
import ScenarioForm, {
  INPUT_TAB_IDS,
  BUDGET_MARKET_AREAS,
  attentionMark,
  inputTabDefs,
  inputTabOf,
} from "./ScenarioForm";
import Sidebar, { type NavGroup } from "./Sidebar";
import SocialSecurityChart from "./SocialSecurityChart";
import { MAX_PINS, PinnedComparison, StrategyBar, strategyLabel, type Pin } from "./StrategyBar";
import StartHere from "./StartHere";
import { HEALTH_COSTS_ID, HealthPremiumsNotice, NEAR_CLIFF_MARGIN_ID } from "./HealthCosts";
import StrategyPanel from "./StrategyPanel";
import InheritancePanel from "./InheritancePanel";
import {
  ComparePanel,
  EarlyClaimPanel,
  LeverPanel,
  RmdCard,
  SearchTable,
  WaterfallView,
} from "./StrategyViews";
import { Badge, TabPanel, useStoredFlag, useTabState } from "./Tabs";
import BudgetMarketBar, { essentialsError } from "./BudgetMarketBar";
import SaveMenu, { saveChip } from "./SaveMenu";
import { suggestNote } from "./scenarioDiff";
import { PHONE_QUERY, useMediaQuery } from "./useMediaQuery";
import VersionHistory from "./VersionHistory";
import WithdrawalSummary, { type AccountMeta } from "./WithdrawalSummary";
import YearTable from "./YearTable";

/** Edits are autosaved to the server as the plan's draft after this pause (ms). */
export const DRAFT_DELAY_MS = 600;
/** A draft write that failed for a passing reason is tried again after this pause (ms). */
export const DRAFT_RETRY_MS = 5000;

/** JSON with sorted keys, so two scenarios compare equal regardless of key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)))
      : v,
  );
}

const discardQuestion = (n: number) =>
  `Discard your changes since version ${n}? They are not saved as a version and cannot be brought back.`;

/** Asks before opening or restoring another version drops unsaved changes; true to go ahead. */
function confirmLeaveChanges(unsaved: boolean, what: string): boolean {
  return (
    !unsaved ||
    window.confirm(
      `You have unsaved changes. ${what} Save them as a version first to keep them. Continue?`,
    )
  );
}

/** The scenario as the projection sees it. The recommendation weights, floor and path count are
 * saved with the plan but only steer the recommender, so editing them must not rerun the
 * projection or mark its result stale. */
function projectionKey(scenario: Scenario): string {
  return canonical({ ...scenario, recommendation: undefined });
}

/** The sidebar groups below Inputs, in order (results-pages review §16). */
const RESULT_GROUPS = [
  { id: "results", label: "Results" },
  { id: "explore", label: "Explore" },
  { id: "improve", label: "Improve" },
] as const;

/** The results tabs in the sidebar, by group and in order. */
export const OUTPUT_TABS = [
  { id: "overview", label: "Overview", short: "Overview", group: "results" },
  { id: "projection", label: "Year by year", short: "Year by year", group: "results" },
  { id: "taxes", label: "Taxes and cliffs", short: "Taxes and cliffs", group: "results" },
  { id: "strategy", label: "Withdrawals", short: "Withdrawals", group: "results" },
  { id: "inheritance", label: "Heirs", short: "Heirs", group: "results" },
  { id: "compare", label: "Compare", short: "Compare", group: "explore" },
  { id: "montecarlo", label: "Market risk", short: "Market risk", group: "explore" },
  { id: "ideas", label: "Ideas", short: "Ideas", group: "improve" },
  { id: "roth", label: "Roth conversions", short: "Roth", group: "improve" },
] as const;
/** Version history is about the plan's versions, not a result: a toolbar button opens it. */
const HISTORY_TAB = { id: "history", label: "Version history" } as const;
type OutputTab = (typeof OUTPUT_TABS)[number]["id"] | typeof HISTORY_TAB.id;
const OUTPUT_TAB_IDS: string[] = [...OUTPUT_TABS.map((t) => t.id), HISTORY_TAB.id];

/** Plan summary is the last input tab: a checked recap of the inputs, not a result. */
export const REVIEW_TAB = { id: "review", label: "Review your inputs", short: "Review" } as const;

/** The retired `?out=summary` link (bookmarks, the chat) opens Inputs › Review your inputs: the
 * hash is rewritten in place. True when it was such a link. */
function takeOldSummaryLink(): boolean {
  const [base, query = ""] = window.location.hash.split("?");
  const p = new URLSearchParams(query);
  if (p.get("out") !== "summary") return false;
  p.delete("out");
  p.set("in", REVIEW_TAB.id);
  window.history.replaceState(null, "", `${base || "#/"}?${p.toString()}`);
  return true;
}

/** Retired results tab ids and where they open now. Bookmarks, the chat's show_tab and in-page
 * links may still use them; each lands on its section of the tab that replaced it. */
const TAB_REDIRECTS: Record<string, { tab: OutputTab; section: string }> = {
  waterfall: { tab: "taxes", section: "taxes-waterfall" },
  cliffs: { tab: "taxes", section: "taxes-cliffs" },
  levers: { tab: "ideas", section: "ideas-quick" },
  recommendations: { tab: "ideas", section: "ideas-full" },
  locations: { tab: "compare", section: `${COMPARE_PART}places` },
};
const TAB_ALIASES = Object.fromEntries(
  Object.entries(TAB_REDIRECTS).map(([old, r]) => [old, r.tab]),
);

/** Tabs whose panels hold their own state (jobs, analyses): once opened they stay mounted (hidden
 * when not shown) so switching tabs neither reruns nor loses them. The other tabs draw from the
 * projection result kept in the editor and render only while shown. */
const KEEP_MOUNTED = new Set<string>(["ideas", "compare", "montecarlo", "roth", "history"]);

/** Pinned options live in the browser (they are references to saved versions, not inputs). */
function usePins(planId: number): [Pin[], (p: Pin[]) => void] {
  const key = `rp.pins.${planId}`;
  const [pins, setPins] = useState<Pin[]>(() => {
    try {
      return JSON.parse(window.localStorage.getItem(key) ?? "[]") as Pin[];
    } catch {
      return [];
    }
  });
  const set = (p: Pin[]) => {
    setPins(p);
    try {
      window.localStorage.setItem(key, JSON.stringify(p));
    } catch {
      // Storage disabled: pins last for this page view.
    }
  };
  return [pins, set];
}

/** What `summary.score` adds up (`run.py`, the projection's `score`). */
const SCORE_TERMS =
  "federal tax + IRMAA − ACA credit + tax on the pre-tax balance left at the end + local net cost (state/local tax − foreign tax credit + property and wealth taxes + health care abroad)";

export function Summary({
  result,
  real,
  names,
}: {
  result: ProjectionResult;
  real: boolean;
  /** People's names by owner id (`personNames`). */
  names?: Record<string, string>;
}) {
  const s = result.summary;
  const tax = lifetimeIncomeTax(s);
  const ss = Object.entries(s.social_security_start)
    .map(([who, y]) => `${personName(names, who)} ${y ?? "—"}`)
    .join(", ");
  const list = (years: number[]) => (years.length === 0 ? "None" : years.join(", "));
  const balances = distinctBalances([
    {
      key: "net_to_heirs",
      label: "Left to heirs, after all tax",
      short: "left to heirs",
      value: real ? s.net_to_heirs_real : s.net_to_heirs,
    },
    {
      key: "after_tax_ending",
      label: "Left at the end, after tax (nominal $)",
      short: "left at the end after tax",
      value: s.after_tax_ending_balance,
    },
    {
      key: "ending",
      label: `Ending balance (${result.end_year})`,
      short: "ending balance",
      value: real ? s.ending_balance_real : s.ending_balance,
    },
  ]);
  const group = (title: string, tiles: ReactNode) => (
    <section className="tile-group" aria-label={title}>
      <h4 className="kpi-subhead">{title}</h4>
      <dl className="tiles tiles-detail">{tiles}</dl>
    </section>
  );
  // One closed fold: the headline figures are on the Overview and in the answer above, so the
  // year table comes next on screen.
  return (
    <details className="totals-fold" data-testid="totals-fold">
      <summary>Totals</summary>
      <div role="group" aria-label="Projection summary">
        <p className="muted small" data-testid="tiles-units">
          Lifetime sums are in nominal dollars (the dollars of each year); the real-dollars switch
          changes only Left to heirs and Ending balance.
        </p>
        <div className="tile-groups">
          {group(
            "Strategy",
            <>
              <div>
                <dt>Strategy</dt>
                <dd className="small">{s.strategy}</dd>
              </div>
              <div>
                <dt>Strategy score (lower is better)</dt>
                <dd>
                  {money(Number(s.score))}
                  <span className="tile-sub">{SCORE_TERMS}</span>
                </dd>
              </div>
              <div>
                <dt>Roth conversions</dt>
                <dd>{money(Number(s.lifetime_conversions))}</dd>
              </div>
            </>,
          )}
          {balances.length > 0 &&
            group(
              "Balances",
              balances.map((b) => (
                <div key={b.key}>
                  <dt>{b.label}</dt>
                  <dd>{b.text}</dd>
                </div>
              )),
            )}
          {group(
            "Tax",
            <>
              <div title={`${INCOME_TAX_LABEL}, nominal dollars`}>
                <dt>{INCOME_TAX_LABEL}</dt>
                <dd>
                  {money(tax.total)}
                  <span className="tile-sub">{incomeTaxParts(tax)}</span>
                </dd>
              </div>
              <div>
                <dt>Total tax on the way to heirs</dt>
                <dd>{s.tax_on_heirs == null ? "—" : money(Number(s.tax_on_heirs))}</dd>
              </div>
            </>,
          )}
          {group(
            "Cliffs",
            <>
              <div>
                <dt>Lifetime income-cliff effect (inside Health care)</dt>
                <dd>
                  {money(Number(s.lifetime_cliff_costs))}
                  <span className="tile-sub">
                    lost ACA subsidy {money(Number(s.lifetime_aca_cliff_loss))}, Medicare surcharge{" "}
                    {money(Number(s.lifetime_irmaa_surcharge))}
                  </span>
                </dd>
              </div>
              <div>
                <dt>ACA credits</dt>
                <dd>{money(Number(s.lifetime_aca_credit))}</dd>
              </div>
              <div>
                <dt>Years over the ACA cliff</dt>
                <dd>{list(s.over_aca_cliff_years)}</dd>
              </div>
              <div>
                <dt>Medicaid-eligible years</dt>
                <dd>{list(s.medicaid_years)}</dd>
              </div>
            </>,
          )}
          {group(
            "Timing",
            <>
              <div>
                <dt>Shortfall years</dt>
                <dd>
                  {s.shortfall_years.length === 0
                    ? "None"
                    : `${s.shortfall_years.length} (from ${s.shortfall_years[0]})`}
                </dd>
              </div>
              <div>
                <dt>First RMD year</dt>
                <dd>{s.first_rmd_year ?? "None"}</dd>
              </div>
              <div>
                <dt>Social Security starts</dt>
                <dd>{ss || "—"}</dd>
              </div>
            </>,
          )}
        </div>
      </div>
    </details>
  );
}

/** The last projection run on this page, kept above the editor so a save does not drop it. */
interface LastRun {
  key: string;
  scenario: Scenario;
  result: ProjectionResult;
}

/** Output tabs that run a background job, with the name the header's running cue uses. */
const JOB_TABS: [string, string][] = [
  ["roth", "Optimizer"],
  ["montecarlo", "Monte Carlo"],
  ["ideas", "Recommendations"],
];

/** The server answered 404: the plan (or version) does not exist. */
const isNotFound = (error: unknown) => error instanceof ApiError && error.status === 404;

function Editor({
  plan,
  version,
  initial,
  draftAt,
  onSaved,
  onDiscarded,
  pins,
  setPins,
  lastRun,
  onRan,
  onOpenPlan,
  history,
}: {
  onOpenPlan: (id: number) => void;
  /** The version history panel (it needs the plan's version list, which lives above the editor),
   * told whether there are unsaved changes. */
  history: (unsaved: boolean) => ReactNode;
  plan: PlanDetail;
  version: VersionDetail;
  initial: Scenario;
  draftAt: string | null;
  onSaved: (n: number) => void;
  onDiscarded: () => void;
  pins: Pin[];
  setPins: (p: Pin[]) => void;
  lastRun: LastRun | null;
  onRan: (r: LastRun) => void;
}) {
  const client = useQueryClient();
  const [scenario, setScenario] = useState<Scenario>(initial);
  const [real, setReal] = useState(false);
  const [note, setNote] = useState("");
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(draftAt);
  // A draft write waits out its delay: the latest change is not on the server yet.
  const [waiting, setWaiting] = useState(false);
  const phone = useMediaQuery(PHONE_QUERY);
  const dirty = canonical(scenario) !== canonical(version.scenario);
  // A number box that is blank or mistyped: the plan cannot be saved until it is fixed.
  const numberErrors = useNumberErrors();
  const latest = plan.latest_version ?? version.number;
  // The sidebar shows one group's panel at a time: the inputs of the selected input tab, or the
  // results of the selected output tab. The group is remembered; a link with only `?in=` opens
  // the inputs.
  // Before anything reads the hash: an old summary link becomes the inputs review.
  useState(takeOldSummaryLink);
  const [inputsShown, setInputsShown] = useStoredFlag("navInputs", false);
  useEffect(() => {
    const h = window.location.hash;
    const hasIn = /[?&]in=/.test(h);
    const hasOut = /[?&]out=/.test(h);
    if (hasIn && !hasOut) setInputsShown(true);
    // Opened from the plans list or a new plan (no tab in the URL): start on the Overview.
    else if (!hasIn && !hasOut) setInputsShown(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the editor opens
  }, []);
  // A link followed while the plan is open (the chat asking to show a tab) switches the group too.
  useEffect(() => {
    // Registered before the tab hooks' own listeners, so they read the rewritten hash.
    const onHash = () => {
      takeOldSummaryLink();
      const h = window.location.hash;
      const hasIn = /[?&]in=/.test(h);
      const hasOut = /[?&]out=/.test(h);
      if (hasIn !== hasOut) setInputsShown(hasIn);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setInputsShown is stable enough
  }, []);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // A section to bring into view once its tab has drawn it (an old tab id now opens part of a
  // merged tab); the counter re-runs the scroll even when the tab itself does not change.
  const pendingSection = useRef<string | null>(null);
  const [sectionAsked, setSectionAsked] = useState(0);
  // The Compare picker's mode; null follows the default (the pins once there are two).
  const [compareChoice, setCompareChoice] = useState<CompareMode | null>(null);
  const compareMode = compareChoice ?? defaultCompareMode(pins.length);
  const askSection = (section: string | null) => {
    pendingSection.current = section;
    const mode = compareModeOf(section);
    if (mode) setCompareChoice(mode);
    if (section) setSectionAsked((n) => n + 1);
  };
  const [tab, selectTab] = useTabState(
    "out",
    OUTPUT_TAB_IDS,
    "overview",
    false,
    TAB_ALIASES,
    (old) => askSection(TAB_REDIRECTS[old].section),
  );
  const [inTab, selectInTab] = useTabState("in", [...INPUT_TAB_IDS, REVIEW_TAB.id], "household");
  // Fields the browser rejects: in the input tabs, and in the Budget and Market panel (which also
  // opens and scrolls into view on a bumped signal).
  const [inputFields, setInputFields] = useState<FieldIssue[]>([]);
  const [budgetMarketFields, setBudgetMarketFields] = useState<FieldIssue[]>([]);
  const [issuesOpen, setIssuesOpen] = useState(false);
  // "Go to field": the tab or panel to show, then the field to focus once it is on screen.
  const [pendingFocus, setPendingFocus] = useState<{
    tab: string;
    path?: string;
    el?: HTMLElement;
  } | null>(null);
  const [budgetMarketSignal, setBudgetMarketSignal] = useState(0);
  const openBudgetMarket = () => {
    setDrawerOpen(false);
    setBudgetMarketSignal((n) => n + 1);
  };
  const [visited, setVisited] = useState<Set<string>>(() => new Set([tab]));
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [successRate, setSuccessRate] = useState<string | null>(null);
  // A new tab starts at the top, not at the previous tab's scroll offset.
  const toTop = () => window.scrollTo(0, 0);
  const setTab = (id: string) => {
    if (id === "summary") return setInTab(REVIEW_TAB.id);
    const redirect = TAB_REDIRECTS[id];
    const to = redirect?.tab ?? id;
    toTop();
    selectTab(to);
    setInputsShown(false);
    setDrawerOpen(false);
    setVisited((v) => (v.has(to) ? v : new Set(v).add(to)));
    askSection(redirect?.section ?? null);
  };
  const setInTab = (id: string) => {
    toTop();
    selectInTab(id);
    setInputsShown(true);
    setDrawerOpen(false);
  };
  // The Health costs area sits in the Health tab; the tab mounts on the next render.
  const openHealthCosts = () => {
    setInTab("health");
    window.setTimeout(
      () => document.getElementById(HEALTH_COSTS_ID)?.scrollIntoView?.({ block: "start" }),
      0,
    );
  };
  // The margin is edited on the Health tab; the Taxes and cliffs tab only shows it.
  const openNearCliffMargin = () => {
    setInTab("health");
    window.setTimeout(() => {
      const field = document.getElementById(NEAR_CLIFF_MARGIN_ID);
      field?.scrollIntoView?.({ block: "center" });
      field?.querySelector("input")?.focus();
    }, 0);
  };
  const setBusyFor = (id: string) => (running: boolean) =>
    setBusy((b) => (b[id] === running ? b : { ...b, [id]: running }));

  // The draft revision this editor has seen, and the scenario the server held at that revision
  // (the base of the three-way merge when a chat edit or another tab moved the draft on).
  const draftRev = useRef(plan.draft_rev ?? 0);
  const serverScenario = useRef<Scenario>(initial);
  const latestScenario = useRef<Scenario>(initial);
  useEffect(() => {
    latestScenario.current = scenario;
  });
  const [conflicts, setConflicts] = useState<FieldConflict[]>([]);
  // Field values from just before a server draft was taken in, to highlight what it changed.
  const inputsRef = useRef<HTMLDivElement>(null);
  const beforeAdopt = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    if (beforeAdopt.current && inputsRef.current)
      markChanged(inputsRef.current, beforeAdopt.current);
    beforeAdopt.current = null;
  }, [scenario]);
  // Take the server's newer draft, keep my unsaved fields that it did not touch, and list the
  // fields both of us changed (the server's value stays until I pick mine).
  const adoptServerDraft = (p: PlanDetail) => {
    const rev = p.draft_rev ?? 0;
    if (rev <= draftRev.current) return;
    draftRev.current = rev;
    if (inputsRef.current) beforeAdopt.current = snapshotFields(inputsRef.current);
    const theirs = p.draft && p.draft.base_version === version.number ? p.draft.scenario : null;
    const next = theirs ?? version.scenario;
    const { merged, conflicts: found } = mergeDraft(
      serverScenario.current,
      latestScenario.current,
      next,
    );
    serverScenario.current = next;
    setDraftSavedAt(theirs ? (p.draft?.updated_at ?? null) : null);
    setConflicts((c) => [...c.filter((x) => !found.some((f) => f.path === x.path)), ...found]);
    setScenario(merged as Scenario);
  };

  // Autosave the work in progress to the server (not the browser), so it survives a closed tab.
  const draft = useMutation({
    mutationFn: (s: Scenario) => saveDraft(plan.id, s, version.number, draftRev.current),
    onSuccess: (p, s) => {
      draftRev.current = p.draft_rev ?? draftRev.current;
      serverScenario.current = s;
      setDraftSavedAt(p.draft?.updated_at ?? null);
      client.setQueryData(["plan", plan.id], p);
    },
    onError: (err) => {
      if (!(err instanceof DraftConflict)) return;
      client.setQueryData(["plan", plan.id], err.plan);
      adoptServerDraft(err.plan);
      draft.reset();
    },
  });
  // A draft change pushed from the server (a chat edit, undo) reaches the cached plan; take it.
  useEffect(() => {
    const p = client.getQueryData<PlanDetail>(["plan", plan.id]) ?? plan;
    adoptServerDraft(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a newer revision matters
  }, [plan.draft_rev]);
  const firstRender = useRef(true);
  // The draft write waiting out the delay; written at once if the editor closes first.
  const pendingDraft = useRef<Scenario | null>(null);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    // Typed back to the saved version while the server holds a draft: send the version itself, so
    // the server drops the draft instead of keeping an edit that is no longer there.
    const next = dirty
      ? scenario
      : canonical(serverScenario.current) !== canonical(version.scenario)
        ? version.scenario
        : null;
    pendingDraft.current = next;
    setWaiting(next !== null);
    if (next === null) return;
    const t = setTimeout(() => {
      pendingDraft.current = null;
      setWaiting(false);
      draft.mutate(next);
    }, DRAFT_DELAY_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-arm only when the inputs change
  }, [scenario]);
  // A draft write that failed for a passing reason (no connection, a server hiccup) is tried
  // again with the newest inputs; a refused value (422) waits for the person to fix it.
  const draftRetries =
    !!draft.error && !(draft.error instanceof ApiError && draft.error.status === 422);
  useEffect(() => {
    if (!draftRetries) return;
    const t = setTimeout(() => {
      if (pendingDraft.current === null) draft.mutate(latestScenario.current);
    }, DRAFT_RETRY_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-arm on each failed write
  }, [draftRetries, draft.failureCount, draft.submittedAt]);
  useEffect(
    () => () => {
      const s = pendingDraft.current;
      if (s === null) return;
      saveDraft(plan.id, s, version.number, draftRev.current).then(
        (p) => client.setQueryData(["plan", plan.id], p),
        () => {}, // a newer draft (409) or a lost connection: the next open shows what was kept
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the editor closes
    [],
  );

  const afterSave = async (n: number) => {
    await client.invalidateQueries({ queryKey: ["plan", plan.id] });
    await client.invalidateQueries({ queryKey: ["plans"] });
    onSaved(n);
  };
  // A save or discard replaces the draft: a write still waiting must not bring it back.
  // The inputs the save in flight was sent with; the editor remounts on the new version, so
  // anything typed since then has to be written as a draft on that version first.
  const sentToSave = useRef(scenario);
  const save = useMutation({
    mutationFn: () => {
      pendingDraft.current = null;
      sentToSave.current = scenario;
      return saveVersion(plan.id, scenario, note);
    },
    onSuccess: async (v) => {
      const typed = latestScenario.current;
      if (canonical(typed) !== canonical(sentToSave.current)) {
        pendingDraft.current = null;
        try {
          await client.invalidateQueries({ queryKey: ["plan", plan.id] });
          const rev = client.getQueryData<PlanDetail>(["plan", plan.id])?.draft_rev;
          client.setQueryData(["plan", plan.id], await saveDraft(plan.id, typed, v.number, rev));
        } catch {
          // The version is saved; what was typed since falls back to the usual reopen path.
        }
      }
      await afterSave(v.number);
    },
  });
  const discard = useMutation({
    mutationFn: () => {
      pendingDraft.current = null;
      return discardDraft(plan.id);
    },
    onSuccess: (p) => {
      draftRev.current = p.draft_rev ?? draftRev.current;
      client.setQueryData(["plan", plan.id], p);
      onDiscarded();
    },
  });
  // Undo the newest change on the server's change log (an autosave, a chat edit, a discard or an
  // earlier undo). A change still waiting out the delay is written first, so it is what goes.
  const undo = useMutation({
    mutationFn: async () => {
      const waitingDraft = pendingDraft.current;
      if (waitingDraft !== null) {
        pendingDraft.current = null;
        setWaiting(false);
        await draft.mutateAsync(waitingDraft);
      }
      return undoPlan(plan.id);
    },
    onSuccess: (r) => client.setQueryData(["plan", plan.id], r.plan),
  });
  const undoMessage = undo.error
    ? undo.error instanceof ApiError && undo.error.status === 409
      ? "Nothing to undo since the last saved version."
      : plainError(undo.error)
    : undo.isSuccess
      ? "Undid the last change."
      : null;
  // A result for exactly these inputs from before a save (the editor remounts on save) is kept.
  const [carried] = useState(() =>
    lastRun && lastRun.key === projectionKey(initial) ? lastRun : null,
  );
  // The inputs a run was started with (an edit made while it is in flight must not pass for them).
  const started = useRef(scenario);
  const run = useMutation({
    mutationFn: () => {
      started.current = scenario;
      return dirty ? runProjection(scenario) : runVersion(plan.id, version.number);
    },
    onSuccess: (r) => {
      const ran = started.current;
      setRanScenario(ran);
      onRan({ key: projectionKey(ran), scenario: ran, result: r });
    },
  });
  // Essentials vs discretionary with both amounts 0 is rejected by the server: show the inline
  // field error instead of running.
  const fire = () => {
    if (essentialsError(scenario) === null) run.mutate();
  };
  const result = run.data ?? carried?.result;
  // Cumulative Social Security per claim age for the inputs that were run (no projection).
  const [ranScenario, setRanScenario] = useState<Scenario | null>(carried?.scenario ?? null);
  const catalog = useQuery({
    queryKey: ["strategy-catalog"],
    queryFn: getStrategyCatalog,
    staleTime: Infinity,
    retry: false,
  });
  const cumulative = useQuery({
    queryKey: ["ss-cumulative", ranScenario && canonical(ranScenario)],
    queryFn: () => fetchCumulativeSocialSecurity(ranScenario!),
    enabled: ranScenario !== null,
    staleTime: Infinity,
    retry: false,
  });

  // The saved version's own result, for the Overview deltas: fetched with the existing runVersion
  // once per opened version (versions are immutable) and only while the inputs are unsaved. A clean
  // run of these exact inputs is that result, so it seeds the cache and nothing is fetched.
  const savedRunKey = ["version-run", plan.id, version.number];
  const savedRun = useQuery({
    queryKey: savedRunKey,
    queryFn: () => runVersion(plan.id, version.number),
    enabled: dirty,
    staleTime: Infinity,
    retry: false,
  });
  useEffect(() => {
    if (dirty || !result || !ranScenario) return;
    if (projectionKey(ranScenario) !== projectionKey(version.scenario)) return;
    if (client.getQueryData(savedRunKey) === undefined) client.setQueryData(savedRunKey, result);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed when a clean result arrives
  }, [result, dirty]);

  // Run the projection when the editor opens (unless a result for exactly these inputs is
  // carried over from before a save), so the fixed overview header is filled on every page.
  const reran = useRef(false);
  useEffect(() => {
    if (reran.current) return;
    reran.current = true;
    if (!carried) fire();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the editor opens
  }, []);

  // The headline follows the inputs: once a projection has run, any input change reruns it
  // (debounced), so the overview header stays live while a field is edited.
  const strategyKey = projectionKey(scenario);
  const lastKey = useRef(strategyKey);
  useEffect(() => {
    if (lastKey.current === strategyKey) return;
    lastKey.current = strategyKey;
    if (!result) return;
    const t = setTimeout(() => fire(), DRAFT_DELAY_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rerun only when the inputs change
  }, [strategyKey]);

  // Ctrl/Cmd+S does what Save does (set below, once the problems are known). Ctrl/Cmd+Z outside a
  // text box undoes the last change (inside one, the browser undoes the typing).
  const trySave = useRef<() => void>(() => {});
  const tryUndo = useRef<() => void>(() => {});
  useEffect(() => {
    tryUndo.current = () => {
      if (!undo.isPending) undo.mutate();
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        trySave.current();
      }
      const t = e.target as HTMLElement | null;
      const typing =
        !!t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
      if (key === "z" && !e.shiftKey && !typing) {
        e.preventDefault();
        tryUndo.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Leaving the page asks first only while the last change is not on the server: a write waits
  // out its delay or is in flight, or it failed. A kept draft reopens next time.
  const unkept = dirty && (waiting || draft.isPending || draft.isError || draftSavedAt === null);
  useEffect(() => {
    if (!unkept) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ""; // older browsers need it set
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [unkept]);

  // Pinning a strategy: pins a saved version; unsaved edits are saved as a new version first.
  const pinned = (n: number) => pins.some((p) => p.plan_id === plan.id && p.version === n);
  const ranCurrent = ranScenario !== null && projectionKey(ranScenario) === projectionKey(scenario);
  const pinOf = (n: number): Pin => ({
    plan_id: plan.id,
    version: n,
    label: strategyLabel(scenario),
    lifetime_tax: ranCurrent && result ? result.summary.lifetime_federal_tax : null,
  });
  const pin = useMutation({
    mutationFn: async () => {
      if (!dirty) return version.number;
      pendingDraft.current = null;
      const v = await saveVersion(plan.id, scenario, note || `Pinned: ${strategyLabel(scenario)}`);
      return v.number;
    },
    onSuccess: async (n) => {
      setPins([...pins.filter((p) => !(p.plan_id === plan.id && p.version === n)), pinOf(n)]);
      if (dirty) await afterSave(n);
    },
  });
  const pinState = {
    disabled:
      pins.length >= MAX_PINS
        ? `${MAX_PINS} options pinned: unpin one first.`
        : !dirty && pinned(version.number)
          ? `Version ${version.number} is pinned.`
          : null,
    savesFirst: dirty,
    pending: pin.isPending || save.isPending,
  };

  const margin = Number(scenario.health?.near_cliff_margin ?? "5000");
  const names = { taxpayer: scenario.taxpayer.name ?? "", spouse: scenario.spouse?.name ?? "" };
  const withdrawalAccounts = useMemo(() => {
    const meta = new Map<string, AccountMeta>();
    const info = result?.account_info ?? {};
    for (const entry of scenario.accounts) {
      // Stored scenarios wrap the account ({account: {...}}); a UI draft may be flat.
      const plan = ((entry as { account?: AccountPlan["account"] }).account ??
        entry) as AccountPlan["account"];
      const owners = { taxpayer: names.taxpayer, spouse: names.spouse };
      const wrapped = { account: plan } as AccountPlan;
      meta.set(plan.id, {
        name: accountLabel(plan.id, info[plan.id], wrapped, owners),
        kind: info[plan.id]?.kind ?? plan.kind,
      });
    }
    for (const [id, i] of Object.entries(info)) {
      if (!meta.has(id)) {
        meta.set(id, {
          name: accountLabel(id, i, undefined, { taxpayer: names.taxpayer, spouse: names.spouse }),
          kind: i.kind,
        });
      }
    }
    return meta;
  }, [result, scenario.accounts, names.taxpayer, names.spouse]);
  const accountNames = useMemo(
    () => Object.fromEntries([...withdrawalAccounts].map(([id, meta]) => [id, meta.name])),
    [withdrawalAccounts],
  );
  const savedRef = dirty ? null : { planId: plan.id, version: version.number };
  // The server's validation errors: of the run, and of a refused Save or draft write, so those
  // reach the issues list too (once per field).
  const serverRows = [run.error, save.error, draft.error]
    .flatMap((e) => validationErrors(e))
    .filter((e, i, all) => all.findIndex((x) => x.path === e.path) === i);
  const toolbarError = save.error ?? draft.error ?? discard.error ?? pin.error;

  const chip = saveChip({
    dirty,
    writing: waiting || draft.isPending,
    failed: draft.isError,
    retrying: draftRetries,
    viewing: version.number,
    latest,
  });
  const nextVersion = latest + 1;
  const suggestion = useMemo(
    () => (dirty ? suggestNote(version.scenario, scenario, scenario) : ""),
    [dirty, scenario, version.scenario],
  );
  const canDiscard = dirty || draftSavedAt !== null;
  const askDiscard = () => {
    if (!window.confirm(discardQuestion(version.number))) return;
    if (draftSavedAt) discard.mutate();
    else setScenario(version.scenario);
  };
  // The backup file holds saved versions only: unsaved changes are saved as a version first.
  const exportPlan = async () => {
    if (dirty) {
      const ask = `Save as version ${nextVersion} first, then export? The backup file holds saved versions only.`;
      if (!window.confirm(ask)) return;
      if (saveProblems.length > 0) return saveProblems[0].go();
      pendingDraft.current = null;
      const v = await save.mutateAsync().catch(() => null);
      if (v === null) return;
    }
    const a = document.createElement("a");
    a.href = planExportUrl(plan.id);
    a.download = "";
    a.click();
  };

  const spinner = (
    <Badge kind="busy">
      <span className="spinner" aria-hidden="true" /> running
    </Badge>
  );
  // Results pages with nothing to draw say whether the background run is pending, failed or not asked.
  const needsRun = (what: string) => (
    <ProjectionStatus
      hasResult={!!result}
      pending={run.isPending}
      error={run.error}
      onRun={() => fire()}
      what={what}
    />
  );
  const outputTabs = OUTPUT_TABS.map((t) => ({
    id: t.id,
    label: t.label,
    short: t.short,
    group: t.group,
    badge:
      busy[t.id] || (t.id === "projection" && run.isPending) ? (
        spinner
      ) : t.id === "compare" && pins.length > 0 ? (
        <Badge>{pins.length} pinned</Badge>
      ) : undefined,
  }));
  useEffect(() => {
    if (!pendingSection.current) return;
    // Not drawn yet (the run is pending): tried again when the result arrives.
    const el = document.getElementById(pendingSection.current);
    if (!el) return;
    el.scrollIntoView?.({ block: "start" });
    pendingSection.current = null;
  }, [sectionAsked, tab, result]);
  const shown = (id: OutputTab) => tab === id || (KEEP_MOUNTED.has(id) && visited.has(id));
  const out = (id: OutputTab, children: ReactNode) => (
    <TabPanel prefix="output" id={id} active={tab === id}>
      {shown(id) && children}
    </TabPanel>
  );

  // ● on a tab with a field the browser rejects or a path the server refused; Review is ● when any is.
  const attention = new Set<string>(
    [
      ...inputFields.map((f) => f.tab),
      ...serverRows.map((e) => inputTabOf(barePath(e.path))),
    ].filter((t): t is string => !!t && t !== "assumptions"),
  );
  const inputTabs = [
    ...inputTabDefs(attention),
    { ...REVIEW_TAB, badge: attentionMark(attention.size > 0) },
  ];
  const goToField = (tab: string, path?: string, el?: HTMLElement) => {
    if (tab === "budget-market") openBudgetMarket();
    else setInTab(tab);
    setPendingFocus({ tab, path, el });
  };
  /** "Go to field" for a server error's path; undefined when no input tab holds it. */
  const goToPath = (path: string) => {
    const bare = barePath(path);
    const tab = inputTabOf(bare);
    return tab
      ? () => goToField(BUDGET_MARKET_AREAS.includes(tab) ? "budget-market" : tab, bare)
      : undefined;
  };
  const errorRows: IssueRow[] = [
    ...serverRows.map((e, i): IssueRow => ({
      key: `server:${i}`,
      ...serverIssue(e.path, e.message, scenario),
      go: goToPath(e.path),
    })),
    ...(run.error && serverRows.length === 0
      ? [
          {
            key: "run",
            label: "The projection did not run",
            message: plainError(run.error, scenario),
          },
        ]
      : []),
    ...[...inputFields, ...budgetMarketFields].map((f): IssueRow => ({
      key: f.key,
      label: f.label,
      message: f.message,
      go: () => goToField(f.tab, undefined, f.el),
    })),
  ];
  // What stops Save: every number box in error, and the fields and rows the server would refuse
  // (a blank date, overlapping coverages). Save stays clickable and goes to the first of them.
  const fieldIssues = [...inputFields, ...budgetMarketFields];
  const saveProblems = [
    ...numberErrors.map((e) => {
      const prefix = issuePrefix(e.el);
      const text = errorText(e);
      return {
        key: e.id,
        text: prefix ? `${prefix} › ${text}` : text,
        go: () => {
          const tab = fieldIssues.find((f) => f.el === e.el)?.tab;
          if (tab) goToField(tab, undefined, e.el);
          else e.el.focus();
        },
      };
    }),
    ...fieldIssues
      .filter((f) => f.blocking && f.el.dataset.numberInput === undefined)
      .map((f) => ({
        key: f.key,
        text: `${f.label}: ${f.message}`,
        go: () => goToField(f.tab, undefined, f.el),
      })),
  ];
  const doSave = () => {
    if (!dirty || save.isPending) return;
    if (saveProblems.length > 0) saveProblems[0].go();
    else save.mutate();
  };
  useEffect(() => {
    trySave.current = doSave;
  });
  // The first server error of a refused Save or draft write, to offer "Go to field" beside it.
  const toolbarGo = validationErrors(toolbarError)
    .map((e) => goToPath(e.path))
    .find((go) => go !== undefined);
  const runGo = validationErrors(run.error)
    .map((e) => goToPath(e.path))
    .find((go) => go !== undefined);
  const warningRows: IssueRow[] = projectionWarnings(result).map((w) => ({
    key: `warn:${w.key}`,
    label: w.severity === "High" ? "Needs attention" : "Worth a look",
    message: w.text,
    severity: w.severity,
    go: () => (w.open.kind === "output" ? setTab(w.open.id) : setInTab(w.open.id)),
    goLabel: "Open",
  }));
  // The chip counts exactly the rows the fly-out lists.
  const issues = errorRows.length + warningRows.length;
  const openIssues = () => setIssuesOpen(true);
  const closeIssues = () => {
    setIssuesOpen(false);
    document.querySelector<HTMLElement>(".ov-issues")?.focus();
  };
  useEffect(() => {
    if (!pendingFocus) return;
    const t = setTimeout(() => {
      const { tab, path, el } = pendingFocus;
      const root =
        tab === "budget-market"
          ? document.querySelector(".budget-market")
          : document.getElementById(`input-panel-${tab}`);
      let target: HTMLElement | null | undefined = el?.isConnected ? el : null;
      // A field that names its scenario path, else the label that reads like the path's end.
      if (!target && path && root)
        target = Array.from(root.querySelectorAll<HTMLElement>("[data-path]")).find(
          (f) => f.dataset.path === path,
        );
      if (!target && path && root) {
        const name = pathLabel(path.split(".").pop() ?? "").toLowerCase();
        target = Array.from(root.querySelectorAll("label"))
          .find((l) => l.querySelector(":scope > span")?.textContent?.trim().toLowerCase() === name)
          ?.querySelector("input, select");
      }
      target ??= root?.querySelector<HTMLElement>("input, select");
      target?.closest("details")?.setAttribute("open", "");
      target?.scrollIntoView?.({ block: "center" });
      target?.focus();
      setPendingFocus(null);
    }, 0);
    return () => clearTimeout(t);
  }, [pendingFocus]);
  // The Assumptions link opens the bar; every other id is an input tab.
  const openInput = (id: string) =>
    BUDGET_MARKET_AREAS.includes(id) ? openBudgetMarket() : setInTab(id);
  const navGroups: NavGroup[] = [
    {
      id: "inputs",
      label: "Inputs",
      prefix: "input",
      tabs: inputTabs,
      active: inTab,
      onSelect: setInTab,
    },
    ...RESULT_GROUPS.map((g) => {
      const tabs = outputTabs.filter((t) => t.group === g.id);
      return {
        id: g.id,
        label: g.label,
        prefix: "output",
        tabs,
        // A group not holding the shown tab keeps its first item in the Tab order.
        active: tabs.some((t) => t.id === tab) ? tab : tabs[0].id,
        onSelect: setTab,
      };
    }),
  ];
  const navGroup = inputsShown
    ? "inputs"
    : (OUTPUT_TABS.find((t) => t.id === tab)?.group ?? HISTORY_TAB.id);

  return (
    <div className="projection">
      {/* A button, not a #fragment link: the URL hash holds the route and the tab state. */}
      <button
        type="button"
        className="skip-link"
        onClick={() => document.getElementById("main-content")?.focus()}
      >
        Skip to content
      </button>
      <OverviewHeader
        result={result ?? null}
        real={real}
        status={run.isPending ? "calculating" : run.error ? "error" : "updated"}
        cached={wasCached(result)}
        issues={issues}
        onOpenIssues={openIssues}
        onRerun={() => fire()}
        stale={!!result && !ranCurrent}
        jobs={JOB_TABS.filter(([id]) => busy[id]).map(([, name]) => name)}
        menu={
          <button
            type="button"
            className="ov-menu secondary"
            aria-expanded={drawerOpen}
            aria-controls="shell-nav"
            onClick={() => setDrawerOpen(!drawerOpen)}
          >
            <Icon name="menu" size={18} /> Menu
          </button>
        }
      />
      {issuesOpen && (
        <IssuesPanel
          errors={errorRows}
          warnings={warningRows}
          onClose={closeIssues}
          onRecommendations={() => {
            setIssuesOpen(false);
            setTab("recommendations");
          }}
        />
      )}
      <div className="shell">
        <div id="shell-nav" className={`shell-nav${drawerOpen ? " open" : ""}`}>
          <Sidebar label="Plan navigation" groups={navGroups} activeGroup={navGroup} />
        </div>
        <div className="shell-main" id="main-content" tabIndex={-1} ref={inputsRef}>
          <div className="toolbar">
            <div className="toolbar-row">
              <h2 className="page-title">{plan.name}</h2>
              {/* The one save-state line, at every width (input-screens.md §16). */}
              <p className={`save-chip ${chip.kind}`} role="status" data-testid="save-chip">
                <span className="dot" aria-hidden="true">
                  ●{" "}
                </span>
                {chip.text}
              </p>
              <form
                className="toolbar-actions"
                aria-label="Save version"
                onSubmit={(e) => {
                  e.preventDefault();
                  doSave();
                }}
              >
                <SaveMenu
                  next={nextVersion}
                  base={version.number}
                  dirty={dirty}
                  saving={save.isPending}
                  note={note}
                  onNote={setNote}
                  suggestion={suggestion}
                  copy={
                    <CopyToNewPlan
                      ariaLabel="Make a copy of these inputs as a new plan"
                      defaultName={`Copy of ${plan.name}`}
                      getScenario={() => scenario}
                      copiedFrom={{ plan_id: plan.id, version: version.number }}
                      note={note}
                      discardHere={
                        canDiscard
                          ? async () => {
                              pendingDraft.current = null;
                              if (draftSavedAt) await discardDraft(plan.id);
                            }
                          : undefined
                      }
                      onCreated={onOpenPlan}
                    />
                  }
                  onUndo={() => tryUndo.current()}
                  undoing={undo.isPending}
                  undoMessage={undoMessage}
                  canDiscard={canDiscard}
                  onDiscard={askDiscard}
                  onExport={() => void exportPlan()}
                />
                <button
                  type="button"
                  className="secondary toolbar-history"
                  aria-pressed={!inputsShown && tab === HISTORY_TAB.id}
                  aria-controls={`output-panel-${HISTORY_TAB.id}`}
                  title="Saved versions: open, compare or copy one"
                  onClick={() => setTab(HISTORY_TAB.id)}
                >
                  <Icon name="history" size={18} /> History
                </button>
              </form>
            </div>
            {saveProblems.length > 0 && (
              <p className="field-error blocked-note" role="alert" data-testid="save-blocked">
                {`Can't save yet — ${saveProblems.length} ${saveProblems.length === 1 ? "thing" : "things"} to fix: `}
                {saveProblems.map((p) => p.text).join(" · ")}{" "}
                <button type="button" className="link" onClick={saveProblems[0].go}>
                  Go to field
                </button>
              </p>
            )}
            {plan.copied_from && (
              <p className="muted small copied-from">
                Copied from{" "}
                {plan.copied_from.name != null ? (
                  <button
                    type="button"
                    className="link"
                    onClick={() => onOpenPlan(plan.copied_from!.plan_id)}
                  >
                    {plan.copied_from.name}
                  </button>
                ) : (
                  "a deleted plan"
                )}{" "}
                v{plan.copied_from.version}
              </p>
            )}
            {toolbarError && (
              <p role="alert" className="error">
                {plainError(toolbarError, scenario)}
                {toolbarGo && (
                  <>
                    {" "}
                    <button type="button" className="link" onClick={toolbarGo}>
                      Go to field
                    </button>
                  </>
                )}
              </p>
            )}
          </div>
          {conflicts.length > 0 && (
            <div className="notice" role="alert">
              <p>
                A chat edit changed {conflicts.length === 1 ? "a field" : "fields"} you were also
                editing. The chat&rsquo;s value is shown; choose which to keep.
              </p>
              <ul>
                {conflicts.map((c) => (
                  <li key={c.path}>
                    <strong>{pathLabel(c.path)}</strong>: yours {String(JSON.stringify(c.mine))},
                    chat {String(JSON.stringify(c.theirs))}{" "}
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setScenario((s) => keepMine(s, c));
                        setConflicts((all) => all.filter((x) => x.path !== c.path));
                      }}
                    >
                      Keep mine
                    </button>{" "}
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setConflicts((all) => all.filter((x) => x.path !== c.path))}
                    >
                      Keep chat&rsquo;s
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {/* Phones: the toolbar scrolls away, so a bar at the bottom keeps the save state and
          Save in reach while there are changes. */}
          {phone && dirty && (
            <div className="save-bar" role="region" aria-label="Unsaved changes">
              <span className={`save-chip ${chip.kind}`}>
                <span className="dot" aria-hidden="true">
                  ●{" "}
                </span>
                {chip.kind === "failed" ? chip.text : "Changes kept"}
              </span>
              <button
                type="button"
                className="save dirty"
                disabled={save.isPending}
                onClick={doSave}
              >
                {save.isPending ? "Saving…" : `Save version ${nextVersion}`}
              </button>
            </div>
          )}

          {/* Every plan is created with version 1, so "no saved versions" means none beyond it.
          Overview only; it stays mounted through edits so the page does not jump (audit N1), and
          hides on navigation or dismissal. */}
          {!inputsShown && tab === "overview" && (
            <StartHere planId={plan.id} hasVersions={plan.versions.length > 1} onOpenTab={setTab} />
          )}

          <HealthPremiumsNotice
            planId={plan.id}
            versions={plan.versions}
            onOpen={openHealthCosts}
          />

          <StrategyBar
            scenario={scenario}
            onChange={setScenario}
            result={result}
            real={real}
            onReal={setReal}
            successRate={successRate}
            pins={pins}
            onPin={() => pin.mutate()}
            onUnpin={(p) => setPins(pins.filter((x) => x !== p))}
            pinState={pinState}
          />
          <BudgetMarketBar
            planId={plan.id}
            scenario={scenario}
            onChange={setScenario}
            saved={version.scenario}
            result={ranCurrent ? (result ?? null) : null}
            savedResult={dirty ? savedRun.data : null}
            real={real}
            onIssues={setBudgetMarketFields}
            openSignal={budgetMarketSignal}
            onOpenHealthCosts={openHealthCosts}
          />
          {run.error && (
            <p role="alert" className="error" data-testid="run-error">
              {plainError(run.error, scenario)}
              {runGo && (
                <>
                  {" "}
                  <button type="button" className="link" onClick={runGo}>
                    Go to field
                  </button>
                </>
              )}
            </p>
          )}

          {/* Both groups stay mounted (inputs count their invalid fields, results keep their jobs);
          only the selected group is shown. */}
          <section className="inputs" aria-label="Inputs" hidden={!inputsShown}>
            {/* The open tab's name, so each input page says what it holds (Housing, Health…). */}
            <h2>{inputTabs.find((t) => t.id === inTab)?.label ?? "Inputs"}</h2>
            <TabPanel prefix="input" id={REVIEW_TAB.id} active={inTab === REVIEW_TAB.id}>
              {inTab === REVIEW_TAB.id && (
                <PlanSummary
                  scenario={scenario}
                  onOpenInput={openInput}
                  saved={version.scenario}
                  problems={errorRows.map((r) => ({
                    key: r.key,
                    text: `${r.label}: ${r.message}`,
                    go: r.go,
                  }))}
                />
              )}
            </TabPanel>
            <ScenarioForm
              scenario={scenario}
              onChange={setScenario}
              tab={inTab}
              onTab={setInTab}
              onIssues={setInputFields}
              result={ranCurrent ? result : null}
            />
          </section>

          <section className="results" aria-label="Strategy and results" hidden={inputsShown}>
            <h2>{[...OUTPUT_TABS, HISTORY_TAB].find((t) => t.id === tab)?.label}</h2>
            <StaleResultsNote />

            {out(
              "overview",
              <OverviewPage
                result={result ?? null}
                planName={plan.name}
                real={real}
                onReal={setReal}
                running={run.isPending}
                error={run.error}
                onRun={() => fire()}
                accounts={scenario.accounts}
                owners={names}
                issueCount={errorRows.length}
                onOpenIssues={openIssues}
                onOpenTab={setTab}
                onOpenInput={openInput}
                saved={dirty ? savedRun.data : null}
                scenario={scenario}
              />,
            )}

            {out(
              "projection",
              result ? (
                <section aria-label="Results">
                  <PageAnswer>{projectionAnswer(result)}</PageAnswer>
                  <h3>{result.scenario_name || "Projection"}</h3>
                  <p className="muted">
                    {result.start_year}–{result.end_year}, {describeReturnPath(result.return_path)},
                    inflation {(Number(result.inflation) * 100).toFixed(1)}%. Years after the last
                    verified tax year use projected (inflation-indexed) rules.
                  </p>
                  <Summary result={result} real={real} names={personNames(scenario)} />
                  <BalanceChart
                    rows={result.rows}
                    accounts={scenario.accounts}
                    info={result.account_info}
                    owners={names}
                    real={real}
                  />
                  <YearTable
                    rows={result.rows}
                    real={real}
                    margin={margin}
                    policy={result.strategy_search?.chosen}
                    labels={accountNames}
                    people={personNames(scenario)}
                  />
                </section>
              ) : (
                needsRun("balances by account, the income and tax tables and the year table")
              ),
            )}

            {out(
              "strategy",
              <>
                {needsRun("the withdrawal summary and the strategy search")}
                {result && (
                  <PageAnswer>{withdrawalsAnswer(result, withdrawalAccounts, real)}</PageAnswer>
                )}
                {result && (
                  <WithdrawalSummary result={result} accounts={withdrawalAccounts} real={real} />
                )}
                {result?.strategy_search && <SearchTable search={result.strategy_search} />}
                <StrategyPanel
                  scenario={scenario}
                  presets={catalog.data?.presets}
                  onChange={setScenario}
                />
              </>,
            )}

            {out(
              "taxes",
              result ? (
                <>
                  <PageAnswer>
                    {waterfallAnswer(result)} {cliffsAnswer(result, margin)}
                  </PageAnswer>
                  <div id="taxes-waterfall">
                    <RmdCard rmd={result.rmd_outlook} tax={result.tax_outlook} />
                    <WaterfallView rows={result.rows} />
                  </div>
                  <section id="taxes-cliffs" aria-labelledby="taxes-cliffs-heading">
                    <h3 id="taxes-cliffs-heading">Income against tax and cliff lines, by year</h3>
                    <CliffChart rows={result.rows} real={real} />
                    <p className="muted small" data-testid="near-cliff-margin">
                      Warning margin: {money(margin)} of income below a line (
                      <button type="button" className="link" onClick={openNearCliffMargin}>
                        change on the Health tab
                      </button>
                      ).
                    </p>
                    <div className="actions">
                      <span className="muted" aria-live="polite" data-testid="near-cliff-count">
                        {(() => {
                          const years = result.rows.filter((r) =>
                            r.cliffs.headroom.some(
                              (h) => h.headroom !== null && Number(h.headroom) <= margin,
                            ),
                          ).length;
                          return `${years} year${years === 1 ? "" : "s"} within ${money(margin)} of a cliff`;
                        })()}
                        {result.summary.irmaa_missing_lookback_years.length > 0 &&
                          `; IRMAA lookback MAGI missing for ${result.summary.irmaa_missing_lookback_years.join(", ")} (enter prior-year MAGI)`}
                      </span>
                    </div>
                    {result.rows.some((r) =>
                      r.cliffs.headroom.some((h) => h.cliff === "aca_target"),
                    ) && (
                      <p data-testid="cap-years">
                        {(result.summary.over_aca_target_years ?? []).length === 0
                          ? "MAGI stays under your ACA cap in every year it applies."
                          : `MAGI is over your ACA cap in ${result.summary.over_aca_target_years!.join(", ")}. Open a year's math for the reason.`}
                      </p>
                    )}
                    <p className="muted small">
                      Near-cliff badges per year are in the year table on the Year by year tab.
                    </p>
                  </section>
                  <FeieResults result={result} names={names} />
                </>
              ) : (
                needsRun(
                  "income tax by year, the RMD tax threshold and the ACA, IRMAA and Medicaid cliffs",
                )
              ),
            )}

            {out(
              "roth",
              <>
                {needsRun("what this plan converts to Roth")}
                {result && <PageAnswer>{rothAnswer(result, real)}</PageAnswer>}
                {result && (
                  <ConversionChart
                    real={real}
                    points={result.rows.map((r) => ({
                      year: r.year,
                      deflator: r.deflator,
                      conversion: r.conversions,
                      room: r.cliffs.headroom.find((h) => h.cliff === "aca_target")?.headroom,
                    }))}
                  />
                )}
                <OptimizerPanel
                  scenario={scenario}
                  saved={savedRef}
                  real={real}
                  onApplied={afterSave}
                  onRunning={setBusyFor("roth")}
                />
              </>,
            )}

            {out(
              "ideas",
              <>
                <PageAnswer>
                  Two ways to find a better plan: try one change at a time on fixed returns (takes
                  seconds), or rank whole plans by what matters to you across market paths.
                </PageAnswer>
                <section id="ideas-quick" aria-labelledby="ideas-quick-heading">
                  <h3 id="ideas-quick-heading">Quick: one change at a time</h3>
                  <LeverPanel scenario={scenario} saved={savedRef} />
                  {cumulative.data && <SocialSecurityChart data={cumulative.data} real={real} />}
                  <EarlyClaimPanel scenario={scenario} saved={savedRef} real={real} />
                </section>
                <section id="ideas-full" aria-labelledby="ideas-full-heading">
                  <h3 id="ideas-full-heading">Full: best overall plan</h3>
                  <RecommendationsPanel
                    scenario={scenario}
                    onChange={setScenario}
                    saved={savedRef}
                    onApplied={afterSave}
                    onRunning={setBusyFor("ideas")}
                  />
                </section>
              </>,
            )}

            {out(
              "compare",
              <>
                <PageAnswer>
                  {pins.length > 0
                    ? `${pins.length} pinned option${pins.length === 1 ? "" : "s"}. Pick what to compare this plan with below.`
                    : "Nothing compared yet: compare this plan with a strategy preset, an ACA income limit, where to live or another plan or version below, or pin saved versions from the strategy bar to see them side by side."}
                </PageAnswer>
                <CompareModes
                  mode={compareMode}
                  onMode={setCompareChoice}
                  parts={{
                    pinned: <PinnedComparison pins={pins} />,
                    strategy: <ComparePanel scenario={scenario} />,
                    aca: catalog.data ? (
                      <CapStrategyCompare scenario={scenario} presets={catalog.data.presets} />
                    ) : (
                      <p className="muted">Loading the strategy presets…</p>
                    ),
                    places: (
                      <TimelineComparePanel
                        scenario={scenario}
                        onAddTimeline={() => openInput("locations")}
                        onChange={setScenario}
                        onFillIn={(id) => {
                          openInput("locations");
                          revealPlace(id);
                        }}
                        nested
                      />
                    ),
                    other: (
                      <section aria-label="Compare with another plan or version">
                        <p className="muted">
                          Another plan, or any saved version, side by side on the headline results.
                        </p>
                        <div className="actions">
                          <a className="button secondary" href="#/compare">
                            Compare with another plan or version
                          </a>
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => setTab("history")}
                          >
                            Compare versions of this plan
                          </button>
                        </div>
                      </section>
                    ),
                  }}
                />
              </>,
            )}

            {out(
              "montecarlo",
              <MonteCarloPanel
                scenario={scenario}
                onChange={setScenario}
                saved={savedRef}
                onOpenBudgetMarket={() => setInTab("spending")}
                onStatus={(s) => {
                  setBusyFor("montecarlo")(s.running);
                  if (s.successRate !== null) setSuccessRate(s.successRate);
                }}
              />,
            )}

            {out(
              "inheritance",
              result ? (
                <InheritancePanel result={result} real={real} names={names} />
              ) : (
                needsRun("what the heirs receive")
              ),
            )}

            {/* Opened from the toolbar, not a sidebar tab: a plain panel, not a tabpanel. */}
            <div id={`output-panel-${HISTORY_TAB.id}`} hidden={tab !== HISTORY_TAB.id}>
              {shown(HISTORY_TAB.id) && history(dirty || draftSavedAt !== null)}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function openPlanByHash(id: number) {
  window.location.hash = `#/plans/${id}`;
}

export default function ProjectionPage({
  planId,
  onOpenPlan = openPlanByHash,
}: {
  planId: number;
  onOpenPlan?: (id: number) => void;
}) {
  const client = useQueryClient();
  const [opened, setOpened] = useState<number | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [pins, setPins] = usePins(planId);
  const [lastRun, setLastRun] = useState<LastRun | null>(null);
  const plan = useQuery({
    queryKey: ["plan", planId],
    queryFn: () => getPlan(planId),
  });
  const number = opened ?? plan.data?.latest_version ?? null;
  // A version saved behind this page's back (chat autosave) moves a page that was on the newest
  // version on to the new one; a page on an older version the person opened stays there.
  const newest = plan.data?.latest_version ?? null;
  const lastNewest = useRef(newest);
  useEffect(() => {
    const was = lastNewest.current;
    lastNewest.current = newest;
    if (was !== null && newest !== null && newest > was && opened === was) setOpened(null);
  }, [newest, opened]);
  const version = useQuery({
    queryKey: ["version", planId, number],
    queryFn: () => getVersion(planId, number!),
    enabled: number !== null,
    staleTime: Infinity, // versions are immutable
  });
  const restore = useMutation({
    mutationFn: (n: number) => restoreVersion(planId, n),
    onSuccess: async (v) => {
      await client.invalidateQueries({ queryKey: ["plan", planId] });
      setOpened(v.number);
    },
  });

  if (plan.isPending) return <p role="status">Loading the plan…</p>;
  if (isNotFound(plan.error))
    return (
      <p role="alert">
        This plan was not found. It may have been deleted. <a href="#/">All plans</a>
      </p>
    );
  if (plan.error) return <p role="alert">Could not load the plan: {plainError(plan.error)}</p>;
  const p = plan.data;
  if (number === null) return <p role="alert">This plan has no saved versions.</p>;
  if (version.isPending) return <p role="status">Loading version {number}…</p>;
  if (version.error) return <p role="alert">Could not load version: {plainError(version.error)}</p>;

  // The server-side draft belongs to the version it was based on.
  const draft = p.draft && p.draft.base_version === number ? p.draft : null;
  return (
    <div className="plan">
      <Editor
        key={`${number}:${epoch}`}
        plan={p}
        version={version.data}
        initial={draft ? draft.scenario : version.data.scenario}
        draftAt={draft?.updated_at ?? null}
        onSaved={(n) => {
          setOpened(n);
          setEpoch((e) => e + 1);
        }}
        onDiscarded={() => setEpoch((e) => e + 1)}
        pins={pins}
        setPins={setPins}
        lastRun={lastRun}
        onRan={setLastRun}
        onOpenPlan={onOpenPlan}
        history={(unsaved) => (
          <>
            {restore.error && (
              <p role="alert" className="error">
                {plainError(restore.error)}
              </p>
            )}
            <VersionHistory
              planId={p.id}
              planName={p.name}
              onCopied={onOpenPlan}
              versions={p.versions}
              current={number}
              onOpen={(n) => {
                // Reopening the version on screen keeps its draft: nothing to ask.
                const what = `Opening version ${n} sets them aside, and an edit there replaces them.`;
                if (n !== number && !confirmLeaveChanges(unsaved, what)) return;
                setOpened(n);
                setEpoch((e) => e + 1);
              }}
              onRestore={(n) => {
                if (confirmLeaveChanges(unsaved, `Restoring version ${n} discards them.`))
                  restore.mutate(n);
              }}
            />
          </>
        )}
      />
    </div>
  );
}
