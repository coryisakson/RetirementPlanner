import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import CopyToNewPlan from "./CopyToNewPlan";
import {
  diffVersions,
  getVersion,
  updateVersion,
  versionExportUrl,
  type HeadlineOrError,
  type VersionDiff,
  type VersionInfo,
} from "./api";
import { plainError } from "./errors";
import { money, when } from "./format";
import PageAnswer from "./PageAnswer";
import { historyAnswer } from "./pageAnswers";

function versionName(v: VersionInfo): string {
  return v.label ? `v${v.number} · ${v.label}` : `v${v.number}`;
}

function show(value: unknown): string {
  if (value === undefined) return "—";
  if (value === null) return "null";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function HeadlineCell({ side }: { side: HeadlineOrError }) {
  if (side.error) return <span className="error">{side.error}</span>;
  return null;
}

function Headlines({ diff }: { diff: VersionDiff }) {
  const r = diff.results;
  if (!r) return null;
  const rows: [string, (s: HeadlineOrError) => string][] = [
    ["Lifetime federal tax", (s) => money(Number(s.headline?.lifetime_federal_tax))],
    ["Lifetime additional tax", (s) => money(Number(s.headline?.lifetime_additional_tax))],
    [
      "Lifetime income-cliff effect",
      (s) =>
        `${money(Number(s.headline?.lifetime_cliff_costs))} (lost subsidy ${money(
          Number(s.headline?.lifetime_aca_cliff_loss),
        )}, Medicare surcharge ${money(Number(s.headline?.lifetime_irmaa_surcharge))})`,
    ],
    ["Years near a cliff", (s) => String(s.headline?.near_cliff_years ?? 0)],
    [
      "Ending balance",
      (s) => `${money(Number(s.headline?.ending_balance))} (${s.headline?.end_year})`,
    ],
    ["Ending balance (real)", (s) => money(Number(s.headline?.ending_balance_real))],
    [
      "Left to heirs, after all tax",
      (s) =>
        s.headline?.net_to_heirs == null
          ? "—"
          : `${money(Number(s.headline.net_to_heirs))} (tax on the way ${money(
              Number(s.headline.tax_on_heirs),
            )})`,
    ],
    [
      "First shortfall year",
      (s) =>
        s.headline?.first_shortfall_year == null
          ? "None"
          : `${s.headline.first_shortfall_year} (${s.headline.shortfall_years} years)`,
    ],
  ];
  return (
    <div className="table-wrap">
      <table aria-label="Headline results">
        <thead>
          <tr>
            <th scope="col">Result</th>
            <th scope="col">{versionName(diff.a)}</th>
            <th scope="col">{versionName(diff.b)}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, get]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              {[r.a, r.b].map((side, i) => (
                <td key={i}>{side.headline ? get(side) : <HeadlineCell side={side} />}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Compare({ planId, a, b }: { planId: number; a: number; b: number }) {
  const diff = useQuery({
    queryKey: ["diff", planId, a, b],
    queryFn: () => diffVersions(planId, a, b),
  });
  if (diff.isPending) return <p>Comparing…</p>;
  if (diff.error) return <p role="alert">Compare failed: {plainError(diff.error)}</p>;
  const d = diff.data;
  return (
    <section aria-label="Version comparison" className="compare">
      <Headlines diff={d} />
      {d.changes.length === 0 ? (
        <p>No input differences between these versions.</p>
      ) : (
        <div className="table-wrap">
          <table aria-label="Input changes">
            <thead>
              <tr>
                <th scope="col">Field</th>
                <th scope="col">Change</th>
                <th scope="col">{versionName(d.a)}</th>
                <th scope="col">{versionName(d.b)}</th>
              </tr>
            </thead>
            <tbody>
              {d.changes.map((c) => (
                <tr key={c.path}>
                  <th scope="row">
                    <code>{c.path}</code>
                  </th>
                  <td>{c.kind}</td>
                  <td>{show(c.a)}</td>
                  <td>{show(c.b)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** A version's note with "Edit note": notes can be added or changed after saving (the inputs of a
 * version never change). */
function VersionNote({ planId, version }: { planId: number; version: VersionInfo }) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(version.note);
  const save = useMutation({
    mutationFn: (note: string) => updateVersion(planId, version.number, { note }),
    onSuccess: async () => {
      setEditing(false);
      await client.invalidateQueries({ queryKey: ["plan", planId] });
    },
  });
  if (!editing)
    return (
      <>
        {version.note}{" "}
        <button
          type="button"
          className="link"
          aria-label={`${version.note ? "Edit the note" : "Add a note"} of version ${version.number}`}
          onClick={() => {
            setText(version.note);
            save.reset();
            setEditing(true);
          }}
        >
          {version.note ? "Edit note" : "Add a note"}
        </button>
      </>
    );
  return (
    <form
      className="inline version-note-form"
      aria-label={`Change the note of version ${version.number}`}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(text.trim());
      }}
    >
      <label>
        <span className="visually-hidden">Note of version {version.number}</span>
        <input
          value={text}
          maxLength={500}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
        />
      </label>
      <button type="submit" disabled={save.isPending}>
        {save.isPending ? "Saving…" : "Save note"}
      </button>
      <button type="button" className="secondary" onClick={() => setEditing(false)}>
        Cancel
      </button>
      {save.error && (
        <span role="alert" className="error">
          {plainError(save.error)}
        </span>
      )}
    </form>
  );
}

export default function VersionHistory({
  planId,
  planName,
  versions,
  current,
  onOpen,
  onRestore,
  onCopied,
}: {
  planId: number;
  planName: string;
  versions: VersionInfo[];
  current: number;
  onOpen: (n: number) => void;
  onRestore: (n: number) => void;
  onCopied: (planId: number) => void;
}) {
  const latest = versions[versions.length - 1]?.number ?? 1;
  const [a, setA] = useState(Math.max(1, latest - 1));
  const [b, setB] = useState(latest);
  const [comparing, setComparing] = useState<[number, number] | null>(null);
  const newestFirst = [...versions].reverse();

  return (
    <section aria-label="Version history" className="history">
      <PageAnswer>{historyAnswer(versions, current)}</PageAnswer>
      <div className="table-wrap">
        <table className="stack-table" role="table" aria-label="Versions">
          <thead role="rowgroup">
            <tr role="row">
              <th scope="col" role="columnheader">
                Version
              </th>
              <th scope="col" role="columnheader">
                Saved
              </th>
              <th scope="col" role="columnheader">
                Note
              </th>
              <th scope="col" role="columnheader">
                Actions
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {newestFirst.map((v) => (
              <tr
                key={v.number}
                role="row"
                aria-current={v.number === current ? "true" : undefined}
              >
                <th scope="row" role="rowheader">
                  {versionName(v)}
                  {v.number === current && <span className="badge">Viewing</span>}
                </th>
                <td role="cell" data-label="Saved">
                  {when(v.created_at)}
                </td>
                <td role="cell" data-label="Note" className="stack-note">
                  <VersionNote planId={planId} version={v} />
                </td>
                <td role="cell" className="row-actions">
                  {v.number !== current && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => onOpen(v.number)}
                      aria-label={`Open this version (${v.number})`}
                    >
                      Open this version
                    </button>
                  )}
                  {v.number !== latest && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => onRestore(v.number)}
                      aria-label={`Restore version ${v.number}`}
                    >
                      Restore
                    </button>
                  )}
                  <CopyToNewPlan
                    ariaLabel={`Make a copy of version ${v.number}`}
                    defaultName={`Copy of ${planName} (v${v.number})`}
                    getScenario={async () => (await getVersion(planId, v.number)).scenario}
                    copiedFrom={{ plan_id: planId, version: v.number }}
                    onCreated={onCopied}
                  />
                  <a
                    className="button secondary"
                    href={versionExportUrl(planId, v.number)}
                    download
                    aria-label={`Export version ${v.number}`}
                  >
                    Export
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {versions.length > 1 && (
        <form
          className="inline"
          aria-label="Compare versions"
          onSubmit={(e) => {
            e.preventDefault();
            setComparing([a, b]);
          }}
        >
          <label>
            Compare{" "}
            <select aria-label="Version A" value={a} onChange={(e) => setA(Number(e.target.value))}>
              {versions.map((v) => (
                <option key={v.number} value={v.number}>
                  {versionName(v)}
                </option>
              ))}
            </select>
          </label>
          <label>
            with{" "}
            <select aria-label="Version B" value={b} onChange={(e) => setB(Number(e.target.value))}>
              {versions.map((v) => (
                <option key={v.number} value={v.number}>
                  {versionName(v)}
                </option>
              ))}
            </select>
          </label>
          <button type="submit">Compare</button>
        </form>
      )}
      {comparing && <Compare planId={planId} a={comparing[0]} b={comparing[1]} />}
      <p className="muted small">
        To compare this plan with pinned versions, a strategy, an ACA income limit, a place or
        another plan: <a href={`#/plans/${planId}?out=compare`}>Open Compare</a>.
      </p>
    </section>
  );
}
