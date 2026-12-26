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
import CopyToNewPlan from "./CopyToNewPlan";
import EmptyState from "./EmptyState";
import { when } from "./format";

function PlanRow({ plan, onOpen }: { plan: PlanSummary; onOpen: (id: number) => void }) {
  const client = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(plan.name);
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

  // Deliberately every render: the Duplicate form widens the open list; setPos bails when unchanged.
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
    // Runs after every render while open: the Duplicate form widens the list.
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
  const refresh = () => client.invalidateQueries({ queryKey: ["plans"] });
  const update = useMutation({
    mutationFn: (changes: { name?: string; archived?: boolean }) => updatePlan(plan.id, changes),
    onSuccess: () => {
      setRenaming(false);
      return refresh();
    },
  });
  const remove = useMutation({ mutationFn: () => deletePlan(plan.id), onSuccess: refresh });

  const confirmDelete = () => {
    const msg = `Delete "${plan.name}" and all ${plan.version_count} saved versions? This cannot be undone. Export it first if you may want it back.`;
    if (window.confirm(msg)) remove.mutate();
  };

  return (
    <tr role="row">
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
          <button type="button" className="link" onClick={() => onOpen(plan.id)}>
            {plan.name}
          </button>
        )}
        {plan.archived && <span className="badge">archived</span>}
        {plan.has_draft && <span className="badge">unsaved draft</span>}
      </th>
      <td role="cell" data-label="Latest version">
        {plan.latest_version ?? "—"}
      </td>
      <td role="cell" data-label="Updated">
        {when(plan.updated_at)}
      </td>
      <td role="cell" data-label="Actions" className="row-actions">
        <button type="button" onClick={() => onOpen(plan.id)} aria-label={`Open ${plan.name}`}>
          Open
        </button>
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
            aria-label={`More actions for ${plan.name}`}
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
                update.mutate({ archived: !plan.archived });
              }}
            >
              {plan.archived ? "Unarchive" : "Archive"}
            </button>
            {plan.latest_version !== null && (
              <CopyToNewPlan
                label="Duplicate"
                ariaLabel={`Duplicate ${plan.name}`}
                defaultName={`Copy of ${plan.name}`}
                getScenario={async () =>
                  (await getVersion(plan.id, plan.latest_version as number)).scenario
                }
                copiedFrom={{ plan_id: plan.id, version: plan.latest_version }}
                onCreated={(id) => {
                  closeMenu();
                  onOpen(id);
                }}
              />
            )}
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
            {(update.error ?? remove.error)?.message}
          </span>
        )}
      </td>
    </tr>
  );
}

export default function PlansPage({ onOpen }: { onOpen: (id: number) => void }) {
  const client = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  const [newName, setNewName] = useState("");
  const importInput = useRef<HTMLInputElement>(null);
  const plans = useQuery({
    queryKey: ["plans", showArchived],
    queryFn: () => listPlans(showArchived),
  });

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

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void file.text().then((text) => doImport.mutate(text));
  };

  const confirmedEmpty = plans.data?.length === 0;

  return (
    <div className="plans">
      {!confirmedEmpty && (
        <div className="actions">
          <a className="button primary" href="#/new">
            New plan (guided)
          </a>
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
            Import plan (JSON)
            <input
              type="file"
              accept="application/json,.json"
              className="visually-hidden"
              aria-label="Import plan file"
              onChange={onFile}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />{" "}
            Show archived
          </label>
        </div>
      )}
      {(create.error ?? doImport.error) && (
        <p role="alert" className="error">
          {doImport.error ? `Import failed: ${doImport.error.message}` : create.error?.message}
        </p>
      )}
      {plans.isPending && <p>Loading plans…</p>}
      {plans.error && <p role="alert">Could not load plans: {plans.error.message}</p>}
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
      {plans.data && plans.data.length > 0 && (
        <div className="table-wrap">
          <table className="plans-table" role="table" aria-label="Plans">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">
                  Plan
                </th>
                <th scope="col" role="columnheader">
                  Latest version
                </th>
                <th scope="col" role="columnheader">
                  Updated
                </th>
                <th scope="col" role="columnheader">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {plans.data.map((p) => (
                <PlanRow key={p.id} plan={p} onOpen={onOpen} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
