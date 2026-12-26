import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ChangeEvent } from "react";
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
  const closeMenu = () => menu.current?.removeAttribute("open");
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
    <tr>
      <th scope="row">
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
      <td>{plan.latest_version ?? "—"}</td>
      <td>{when(plan.updated_at)}</td>
      <td className="row-actions">
        <button type="button" onClick={() => onOpen(plan.id)} aria-label={`Open ${plan.name}`}>
          Open
        </button>
        <details className="row-menu" ref={menu}>
          <summary aria-label={`More actions for ${plan.name}`}>More</summary>
          <div
            className="row-menu-items"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                closeMenu();
                menu.current?.querySelector("summary")?.focus();
              }
            }}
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
          <table aria-label="Plans">
            <thead>
              <tr>
                <th scope="col">Plan</th>
                <th scope="col">Latest version</th>
                <th scope="col">Updated</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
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
