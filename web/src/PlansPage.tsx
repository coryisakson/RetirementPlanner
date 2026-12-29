import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import {
  createPlan,
  deletePlan,
  fetchSample,
  getVersion,
  importPlan,
  listPlans,
  planExportUrl,
  updatePlan,
  type PlanSummary,
} from "./api";
import { importErrorText, plainError } from "./errors";
import CopyToNewPlan from "./CopyToNewPlan";
import EmptyState from "./EmptyState";
import FinishPlanCard from "./FinishPlanCard";
import { relativeTime, when } from "./format";
import WelcomeBand, { type BandState } from "./WelcomeBand";

/** Beyond this many listed plans a name filter appears. */
const FILTER_FROM = 9;
/** A skeleton replaces the plain loading text only if the list takes longer than this. */
const SKELETON_DELAY_MS = 400;

/** "Retire at 62 · 3 versions · exported Dec 28, 2026", or null if the text is not a plan file. */
function importFacts(text: string): string | null {
  try {
    const f = JSON.parse(text) as {
      format?: unknown;
      exported_at?: string;
      versions?: { scenario?: { taxpayer?: { birth_date?: string; retirement_date?: string } } }[];
    };
    if (f.format !== "retirement-planner.plan" || !Array.isArray(f.versions)) return null;
    const parts: string[] = [];
    const me = f.versions[f.versions.length - 1]?.scenario?.taxpayer;
    const born = Number(me?.birth_date?.slice(0, 4));
    const retires = Number(me?.retirement_date?.slice(0, 4));
    if (born > 0 && retires > born) parts.push(`Retire at ${retires - born}`);
    const n = f.versions.length;
    parts.push(`${n} ${n === 1 ? "version" : "versions"}`);
    const at = f.exported_at ? new Date(f.exported_at) : null;
    if (at && !Number.isNaN(at.getTime()))
      parts.push(
        `exported ${at.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`,
      );
    return parts.join(" · ");
  } catch {
    return null;
  }
}

/** Newest edit first; ties by name, then id. Archived plans sort after every active plan. */
function byRecent(a: PlanSummary, b: PlanSummary): number {
  return (
    Number(a.archived) - Number(b.archived) ||
    new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime() ||
    a.name.localeCompare(b.name) ||
    a.id - b.id
  );
}

/** A saved-at time as relative text, with the exact local time as the tooltip. */
function Time({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={when(iso)}>
      {relativeTime(iso)}
    </time>
  );
}

/** Names for assistive tech: the plan's name, plus version and save time when another listed plan
 * shares that name (names are not unique), plus the id if even that is identical. */
function accessibleLabels(plans: PlanSummary[]): Map<number, string> {
  const named = new Map<string, number>();
  for (const p of plans) named.set(p.name, (named.get(p.name) ?? 0) + 1);
  const detailed = new Map<string, number>();
  const text = (p: PlanSummary) =>
    `${p.name} (version ${p.latest_version ?? "none"}, saved ${when(p.updated_at)})`;
  for (const p of plans) {
    if ((named.get(p.name) ?? 0) > 1) detailed.set(text(p), (detailed.get(text(p)) ?? 0) + 1);
  }
  const labels = new Map<number, string>();
  for (const p of plans) {
    if ((named.get(p.name) ?? 0) < 2) labels.set(p.id, p.name);
    else labels.set(p.id, (detailed.get(text(p)) ?? 0) > 1 ? `${text(p)}, plan ${p.id}` : text(p));
  }
  return labels;
}

function PlanRow({
  plan,
  label,
  isResume,
  onOpen,
  onChanged,
}: {
  plan: PlanSummary;
  label: string;
  isResume: boolean;
  onOpen: (id: number) => void;
  /** After a plan is archived or deleted, so focus does not fall to the page body. */
  onChanged: () => void;
}) {
  const client = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const renamed = useRef(false);
  const [name, setName] = useState(plan.name);
  const link = useRef<HTMLAnchorElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const items = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // The popover is position: fixed at the button's viewport rect (like Sidebar's flyout), so the
  // table's overflow wrapper cannot clip it and the row does not grow. Null until measured.
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const closeMenu = () => {
    setMenuOpen(false);
    setPos(null);
  };

  // Deliberately every render: the open list can change size; setPos bails when unchanged.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const button = menu.current?.querySelector("summary");
    const list = items.current;
    if (!menuOpen || !button || !list) return;
    const gap = 4;
    const edge = 8;
    const b = button.getBoundingClientRect();
    const w = list.offsetWidth;
    const h = list.offsetHeight;
    const left = Math.max(edge, Math.min(b.right - w, window.innerWidth - w - edge));
    const below = b.bottom + gap;
    const top = below + h > window.innerHeight - edge ? Math.max(edge, b.top - gap - h) : below;
    setPos((old) => (old && old.top === top && old.left === left ? old : { top, left }));
  });

  useEffect(() => {
    if (!menuOpen) return;
    const outside = (e: Event) => {
      if (!menu.current?.contains(e.target as Node)) closeMenu();
    };
    const away = (e: Event) => {
      if (!items.current?.contains(e.target as Node)) closeMenu();
    };
    document.addEventListener("mousedown", outside);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", closeMenu);
    return () => {
      document.removeEventListener("mousedown", outside);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", closeMenu);
    };
  }, [menuOpen]);

  // A renamed row can re-sort; keep keyboard focus on that plan's link.
  useEffect(() => {
    if (renamed.current && !renaming) {
      link.current?.focus();
      renamed.current = false;
    }
  }, [renaming]);

  const refresh = () => client.invalidateQueries({ queryKey: ["plans"] });
  const update = useMutation({
    mutationFn: (changes: { name?: string; archived?: boolean }) => updatePlan(plan.id, changes),
    onSuccess: async (_saved, changes) => {
      if (changes.name !== undefined) renamed.current = true;
      setRenaming(false);
      await refresh();
      if (changes.archived !== undefined) onChanged();
    },
  });
  const remove = useMutation({
    mutationFn: () => deletePlan(plan.id),
    onSuccess: async () => {
      await refresh();
      onChanged();
    },
  });

  const confirmDelete = () => {
    const msg = `Delete "${plan.name}" and all ${plan.version_count} saved versions? This cannot be undone. Export it first if you may want it back.`;
    if (window.confirm(msg)) remove.mutate();
  };

  return (
    <tr role="row" className={isResume ? "recent" : undefined}>
      <th scope="row" role="rowheader">
        {renaming ? (
          <form
            className="inline"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) update.mutate({ name: name.trim() });
            }}
          >
            <input
              aria-label={`New name for ${plan.name}`}
              value={name}
              maxLength={200}
              onChange={(e) => setName(e.target.value)}
            />
            <button type="submit">Save name</button>
            <button type="button" className="secondary" onClick={() => setRenaming(false)}>
              Cancel
            </button>
          </form>
        ) : (
          <>
            <a
              ref={link}
              className="plan-link"
              href={`#/plans/${plan.id}`}
              aria-label={label === plan.name ? undefined : label}
              onClick={(e) => {
                // Let the browser handle modified clicks (new tab); open in-app otherwise.
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                onOpen(plan.id);
              }}
            >
              {plan.name}
            </a>
            {plan.version_count > 1 && (
              <span className="muted plan-version"> v{plan.version_count}</span>
            )}
          </>
        )}
        {plan.copied_from?.name && (
          <div className="muted plan-sub">Copied from “{plan.copied_from.name}”</div>
        )}
      </th>
      <td role="cell" data-label="Last saved">
        <Time iso={plan.updated_at} />
      </td>
      <td role="cell" data-label="Status" className="plan-status">
        {isResume && <span className="badge recent">Most recent</span>}
        {plan.has_draft && (
          <span className="badge warn">
            <span aria-hidden="true">⚠ </span>
            <span>Unsaved changes</span>
          </span>
        )}
        {plan.archived && <span className="badge">Archived</span>}
      </td>
      <td role="cell" data-label="Actions" className="row-actions">
        {plan.latest_version !== null && (
          <CopyToNewPlan
            ariaLabel={`Make a copy of ${label}`}
            defaultName={`Copy of ${plan.name}`}
            getScenario={async () =>
              (await getVersion(plan.id, plan.latest_version as number)).scenario
            }
            copiedFrom={{ plan_id: plan.id, version: plan.latest_version }}
            onCreated={onOpen}
          />
        )}
        <details
          className="row-menu"
          ref={menu}
          open={menuOpen}
          onKeyDown={(e) => {
            if (e.key === "Escape" && menuOpen) {
              closeMenu();
              menu.current?.querySelector("summary")?.focus();
            }
          }}
        >
          <summary
            aria-label={`More actions for ${label}`}
            onClick={(e) => {
              e.preventDefault();
              if (menuOpen) closeMenu();
              else setMenuOpen(true);
            }}
          >
            More
          </summary>
          <div
            className="row-menu-items"
            ref={items}
            style={
              pos
                ? { top: pos.top, left: pos.left }
                : menuOpen
                  ? { visibility: "hidden" }
                  : undefined
            }
          >
            <button
              type="button"
              className="secondary"
              onClick={() => {
                closeMenu();
                setRenaming(true);
              }}
            >
              Rename
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                closeMenu();
                const ask = `Archive "${plan.name}"? It leaves the plans list; tick "Show archived" to see it and unarchive it.`;
                if (plan.archived || window.confirm(ask))
                  update.mutate({ archived: !plan.archived });
              }}
            >
              {plan.archived ? "Unarchive" : "Archive"}
            </button>
            <a
              className="button secondary"
              href={planExportUrl(plan.id)}
              download
              onClick={closeMenu}
            >
              Export
            </a>
            <button
              type="button"
              className="danger"
              onClick={() => {
                closeMenu();
                confirmDelete();
              }}
            >
              Delete
            </button>
          </div>
        </details>
        {(update.error ?? remove.error) && (
          <span role="alert" className="error">
            {plainError(update.error ?? remove.error)}
          </span>
        )}
      </td>
    </tr>
  );
}

/** Once `pending` has stayed true for `ms`, so a fast local server never flashes a skeleton. */
function useDelayed(pending: boolean, ms: number): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(t);
  }, [pending, ms]);
  return late;
}

export default function PlansPage({ onOpen }: { onOpen: (id: number) => void }) {
  const client = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  const [filter, setFilter] = useState("");
  const [newName, setNewName] = useState("");
  const importInput = useRef<HTMLInputElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  // Always fetched with archived plans, so "no plans at all" and "only archived plans" differ.
  const plans = useQuery({ queryKey: ["plans", "all"], queryFn: () => listPlans(true) });
  const showSkeleton = useDelayed(plans.isPending, SKELETON_DELAY_MS);

  const create = useMutation({
    mutationFn: async () => {
      const sample = await fetchSample();
      return createPlan(newName.trim() || sample.name || "New plan", sample);
    },
    onSuccess: async (plan) => {
      await client.invalidateQueries({ queryKey: ["plans"] });
      onOpen(plan.id);
    },
  });

  const doImport = useMutation({
    mutationFn: importPlan,
    onSuccess: async (plan) => {
      await client.invalidateQueries({ queryKey: ["plans"] });
      onOpen(plan.id);
    },
  });

  const [preview, setPreview] = useState<{ text: string; facts: string } | null>(null);
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    doImport.reset();
    setPreview(null);
    if (!file) return;
    void file.text().then((text) => {
      const facts = importFacts(text);
      // A file that does not look like a plan export goes to the server, which says why.
      if (facts === null) doImport.mutate(text);
      else setPreview({ text, facts });
    });
  };

  const all = plans.data ? [...plans.data].sort(byRecent) : null;
  const active = all?.filter((p) => !p.archived) ?? [];
  const resume = active[0] ?? null;
  const listed = showArchived ? (all ?? []) : active;
  const filtering = listed.length >= FILTER_FROM;
  const needle = filtering ? filter.trim().toLowerCase() : "";
  const rows = needle ? listed.filter((p) => p.name.toLowerCase().includes(needle)) : listed;
  const labels = accessibleLabels(listed);
  const confirmedEmpty = all?.length === 0;
  const allArchived = all !== null && all.length > 0 && active.length === 0;
  const loadFailed = plans.error !== null && !plans.data;

  const band: BandState = confirmedEmpty
    ? "first"
    : allArchived
      ? "archived"
      : all
        ? "returning"
        : "loading";

  const afterChange = () => (listHeading.current ?? document.getElementById("app-main"))?.focus();

  const newPlanLink = (
    <a className="button secondary" href="#/new">
      New plan (guided)
    </a>
  );
  const archivedToggle = (
    <label className="archived-toggle">
      <input
        type="checkbox"
        checked={showArchived}
        onChange={(e) => setShowArchived(e.target.checked)}
      />{" "}
      Show archived
    </label>
  );

  return (
    <div className="plans home">
      <WelcomeBand state={band} />
      <FinishPlanCard />
      {preview && (
        <section className="import-preview" aria-label="Plan file preview">
          <p>{preview.facts}</p>
          <div className="row">
            <button
              type="button"
              disabled={doImport.isPending}
              onClick={() => doImport.mutate(preview.text)}
            >
              {doImport.isPending ? "Importing…" : "Import as a new plan"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={doImport.isPending}
              onClick={() => {
                setPreview(null);
                doImport.reset();
              }}
            >
              Cancel
            </button>
          </div>
        </section>
      )}
      {(create.error ?? doImport.error) && (
        <p role="alert" className="error">
          {doImport.error ? importErrorText(doImport.error) : plainError(create.error)}
        </p>
      )}
      <div className="plans-list" aria-busy={plans.isPending}>
        {plans.isPending && (
          <>
            <p className={showSkeleton ? "visually-hidden" : undefined}>Loading plans…</p>
            {showSkeleton && (
              <div className="skeleton" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
            )}
          </>
        )}
        {loadFailed && (
          <div role="alert" className="load-error">
            <p>
              <strong>We couldn&apos;t load your plans.</strong>
            </p>
            <p className="muted">{plainError(plans.error)}</p>
            <button type="button" onClick={() => void plans.refetch()}>
              Try again
            </button>
          </div>
        )}
        {confirmedEmpty && (
          <>
            <EmptyState
              onGuided={() => {
                window.location.hash = "#/new";
              }}
              onSample={() => create.mutate()}
              onImport={() => importInput.current?.click()}
            />
            <input
              ref={importInput}
              type="file"
              accept="application/json,.json"
              className="visually-hidden"
              aria-label="Import plan file"
              tabIndex={-1}
              onChange={onFile}
            />
          </>
        )}
        {all && all.length > 0 && (
          <>
            {resume && (
              <section className="resume-card" aria-labelledby="resume-caption">
                <div className="resume-body">
                  <h3 id="resume-caption">Pick up where you left off</h3>
                  <p className="resume-title" title={resume.name}>
                    {resume.name}
                  </p>
                  <p className="muted">
                    {resume.latest_version === null ? (
                      "No saved version yet"
                    ) : (
                      <>
                        Saved <Time iso={resume.updated_at} />
                        <span className="visually-hidden"> ({when(resume.updated_at)})</span>
                        {" · "}Version {resume.latest_version}
                      </>
                    )}
                  </p>
                  {resume.has_draft && (
                    <p className="notice">
                      <span aria-hidden="true">⚠ </span>Unsaved changes — open to review or discard
                    </p>
                  )}
                  {resume.copied_from?.name && (
                    <p className="muted">Copied from “{resume.copied_from.name}”</p>
                  )}
                  {resume.notes.trim() && (
                    <p className="muted resume-notes">{resume.notes.trim().split("\n")[0]}</p>
                  )}
                </div>
                <div className="resume-actions">
                  <button
                    type="button"
                    className="resume-continue"
                    aria-label={`Continue ${resume.name}`}
                    onClick={() => onOpen(resume.id)}
                  >
                    Continue
                  </button>
                  {resume.latest_version !== null && (
                    <CopyToNewPlan
                      ariaLabel={`Make a copy of ${labels.get(resume.id) ?? resume.name}`}
                      defaultName={`Copy of ${resume.name}`}
                      getScenario={async () =>
                        (await getVersion(resume.id, resume.latest_version as number)).scenario
                      }
                      copiedFrom={{ plan_id: resume.id, version: resume.latest_version }}
                      onCreated={onOpen}
                    />
                  )}
                </div>
              </section>
            )}
            {allArchived && !showArchived && (
              <section className="archived-card" aria-label="All plans archived">
                <p>All your plans are archived. Show archived or start a new plan.</p>
                <div className="list-controls">
                  {archivedToggle}
                  {newPlanLink}
                </div>
              </section>
            )}
            {(!allArchived || showArchived) && (
              // A grid: on a phone the New plan link stays below the list (its DOM place); on
              // wider screens it moves up beside the heading.
              <div className="home-list">
                <h3 ref={listHeading} tabIndex={-1}>
                  Your plans ({listed.length})
                </h3>
                {archivedToggle}
                {filtering && (
                  <label className="plan-filter">
                    Filter plans
                    <input type="text" value={filter} onChange={(e) => setFilter(e.target.value)} />
                  </label>
                )}
                {needle && rows.length === 0 && <p>No plans match “{filter.trim()}”.</p>}
                {rows.length > 0 && (
                  <div className="table-wrap">
                    <table className="plans-table" role="table" aria-label="Plans">
                      <thead role="rowgroup">
                        <tr role="row">
                          <th scope="col" role="columnheader">
                            Plan
                          </th>
                          <th scope="col" role="columnheader">
                            Last saved
                          </th>
                          <th scope="col" role="columnheader">
                            Status
                          </th>
                          <th scope="col" role="columnheader">
                            <span className="visually-hidden">Actions</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody role="rowgroup">
                        {rows.map((p) => (
                          <PlanRow
                            key={p.id}
                            plan={p}
                            label={labels.get(p.id) ?? p.name}
                            isResume={p.id === resume?.id}
                            onOpen={onOpen}
                            onChanged={afterChange}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {newPlanLink}
              </div>
            )}
            <details className="other-ways">
              <summary>Other ways to start</summary>
              <form
                className="inline"
                aria-label="New plan"
                onSubmit={(e) => {
                  e.preventDefault();
                  create.mutate();
                }}
              >
                <input
                  aria-label="New plan name"
                  placeholder="Plan name"
                  value={newName}
                  maxLength={200}
                  onChange={(e) => setNewName(e.target.value)}
                />
                <button type="submit" className="secondary" disabled={create.isPending}>
                  New plan from sample
                </button>
              </form>
              <label className="button secondary">
                Open a plan file
                <input
                  type="file"
                  accept="application/json,.json"
                  className="visually-hidden"
                  aria-label="Import plan file"
                  onChange={onFile}
                />
              </label>
              <p className="muted">
                A .json file you exported from this app (a backup, or from another computer).
              </p>
            </details>
          </>
        )}
      </div>
      {!plans.isPending && (
        <nav className="home-prompts" aria-label="More to explore">
          {active.length >= 2 && (
            <a href="#/compare">
              <svg
                width="20"
                height="20"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
                focusable="false"
              >
                <rect x="2" y="4" width="7" height="12" rx="1.5" />
                <rect x="11" y="4" width="7" height="12" rx="1.5" />
              </svg>
              Compare plans side by side<span aria-hidden="true"> →</span>
            </a>
          )}
          <a href="#/places">
            <svg
              width="20"
              height="20"
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M10 18s6-5.5 6-10a6 6 0 1 0-12 0c0 4.5 6 10 6 10z" />
              <circle cx="10" cy="8" r="2" />
            </svg>
            Places you might live<span aria-hidden="true"> →</span>
          </a>
        </nav>
      )}
    </div>
  );
}
