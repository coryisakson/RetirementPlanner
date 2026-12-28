import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  createLocation,
  deleteLocation,
  listLocations,
  updateLocation,
  type LocationEntry,
  type LocationProfile,
} from "./api";
import AddPlacePanel from "./AddPlacePanel";
import { homeMultiplier, ProfileFacts } from "./ProfileFacts";

interface SourcedLeaf {
  path: string;
  value: unknown;
  source?: string | null;
  verified?: string | null;
  todo?: string | null;
  note?: string | null;
  estimate?: boolean;
  cross_check?: string | null;
  cross_check_url?: string | null;
}

/** A value the user supplied ("Provided by …") rather than one read from an official page. */
export function isUserProvided(l: { source?: string | null }): boolean {
  return Boolean(l.source && !l.source.startsWith("https://"));
}

function Provenance({ l }: { l: SourcedLeaf }) {
  if (l.value === null) return <span className="badge warn">{l.todo}</span>;
  const user = isUserProvided(l);
  return (
    <>
      {user ? (
        <span className="badge">user-provided</span>
      ) : (
        <a href={l.source ?? undefined} rel="noreferrer noopener">
          source
        </a>
      )}{" "}
      {l.estimate && <span className="badge">estimate (editable)</span>}{" "}
      {l.todo && <span className="badge warn">{l.todo}</span>}{" "}
      {user ? l.source : `verified ${l.verified ?? ""}`}
      {l.note && <div className="muted">{l.note}</div>}
      {l.cross_check && (
        <div className="muted">
          Cross-check: {l.cross_check}{" "}
          {l.cross_check_url && (
            <a href={l.cross_check_url} rel="noreferrer noopener">
              official page
            </a>
          )}
        </div>
      )}
    </>
  );
}

/** Every sourced value in a profile (objects with `value` and `source` or `todo`). */
export function sourcedLeaves(node: unknown, path = ""): SourcedLeaf[] {
  if (Array.isArray(node)) return node.flatMap((x, i) => sourcedLeaves(x, `${path}[${i}]`));
  if (node && typeof node === "object") {
    const o = node as Record<string, unknown>;
    if ("value" in o && ("source" in o || "todo" in o))
      return [{ path, ...(o as Omit<SourcedLeaf, "path">) }];
    return Object.entries(o).flatMap(([k, v]) => sourcedLeaves(v, path ? `${path}.${k}` : k));
  }
  return [];
}

function show(v: unknown): string {
  if (v === null || v === undefined) return "null";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

function Sources({ profile }: { profile: LocationProfile }) {
  const leaves = sourcedLeaves(profile);
  return (
    <div className="table-wrap">
      <table className="mini">
        <thead>
          <tr>
            <th scope="col">Value</th>
            <th scope="col">Setting</th>
            <th scope="col">Source / status</th>
          </tr>
        </thead>
        <tbody>
          {leaves.map((l) => (
            <tr key={l.path} className={l.value === null ? "warn" : undefined}>
              <td>
                <code>{l.path}</code>
              </td>
              <td className="clip">{show(l.value).slice(0, 120)}</td>
              <td>
                <Provenance l={l} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Editor({
  initial,
  isNew,
  onDone,
}: {
  initial: LocationProfile;
  isNew: boolean;
  onDone: () => void;
}) {
  const client = useQueryClient();
  const [text, setText] = useState(JSON.stringify(initial, null, 2));
  const [parseError, setParseError] = useState<string | null>(null);
  // The structured fields edit the JSON; they are hidden while the JSON does not parse.
  let current: LocationProfile | null;
  try {
    current = JSON.parse(text) as LocationProfile;
  } catch {
    current = null;
  }
  const save = useMutation({
    mutationFn: (p: LocationProfile) => (isNew ? createLocation(p) : updateLocation(p)),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["locations"] });
      onDone();
    },
  });
  return (
    <form
      aria-label="Edit location profile"
      onSubmit={(e) => {
        e.preventDefault();
        try {
          const p = JSON.parse(text) as LocationProfile;
          setParseError(null);
          save.mutate(p);
        } catch {
          setParseError("Not valid JSON.");
        }
      }}
    >
      <p className="help">
        Every tax value is {"{value, source, verified}"} or {'{value: null, todo: "TODO(verify)…"}'}
        . A null value blocks only the runs that need it, so leave a value null rather than guess. A
        value you supply yourself uses a source starting &quot;Provided by …&quot;; add{" "}
        {'"estimate": true'} for an editable default. Values from an AI chat say
        &quot;unverified&quot; in their source: replace it once you have checked the official page.
        Percentages are fractions (0.05 = 5%); amounts are in the profile&apos;s currency.
      </p>
      {current && (
        <ProfileFacts
          profile={current}
          onChange={(p) => {
            setText(JSON.stringify(p, null, 2));
            setParseError(null);
          }}
        />
      )}
      <textarea
        aria-label="Profile JSON"
        rows={24}
        cols={100}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="actions">
        <button type="submit" disabled={save.isPending}>
          {isNew ? "Create profile" : "Save profile"}
        </button>
        <button type="button" className="secondary" onClick={onDone}>
          Cancel
        </button>
      </div>
      {(parseError ?? save.error) && (
        <p role="alert" className="error">
          {parseError ?? save.error?.message}
        </p>
      )}
    </form>
  );
}

const BLANK: LocationProfile = {
  id: "my-location",
  name: "My location",
  country: "US",
  currency: "USD",
  us_resident: true,
  fpl_area: "contiguous_48_and_dc",
  medicaid_expansion: { value: null, todo: "TODO(verify) Medicaid expansion" },
  local_tax: null,
  health: { kind: "us_cliffs" },
};

/** The location profile library: seeds (read-only, copy to edit) and the user's own profiles. */
export default function LocationsPage() {
  const client = useQueryClient();
  const list = useQuery({ queryKey: ["locations"], queryFn: listLocations });
  const [editing, setEditing] = useState<{ profile: LocationProfile; isNew: boolean } | null>(null);
  const remove = useMutation({
    mutationFn: deleteLocation,
    onSuccess: () => void client.invalidateQueries({ queryKey: ["locations"] }),
  });
  if (list.isPending) return <p>Loading profiles…</p>;
  if (list.error)
    return (
      <p role="alert" className="error">
        {list.error.message}
      </p>
    );
  if (editing)
    return (
      <Editor initial={editing.profile} isNew={editing.isNew} onDone={() => setEditing(null)} />
    );
  return (
    <div>
      <section aria-label="What is a location profile?">
        <h3>What is a location profile?</h3>
        <p className="help">
          A profile is a place you might live. It holds that place&apos;s local income tax, property
          tax, health cost and living cost; US federal tax is always computed on top. Make one per
          country, per US state, or per city only when the city has its own income tax or its costs
          are quite different. Pick a built-in below, copy it to change it, or add a new place with
          an AI chat. Built-in profiles are read-only. Add a profile to a plan under the plan&apos;s
          Inputs › Locations (<a href="#/">All plans</a>).
        </p>
      </section>
      <AddPlacePanel onReview={(profile) => setEditing({ profile, isNew: true })} />
      <button
        type="button"
        className="secondary"
        onClick={() => setEditing({ profile: BLANK, isNew: true })}
      >
        Start from blank
      </button>
      {list.data.map((e: LocationEntry) => (
        <section key={e.profile.id} aria-label={e.profile.name || e.profile.id}>
          <h3>
            {e.profile.name || e.profile.id}{" "}
            <span className="muted">
              ({e.profile.country}, {e.profile.currency ?? "USD"})
            </span>{" "}
            {e.builtin && <span className="badge">built-in</span>}
          </h3>
          {e.unverified.length > 0 && (
            <p className="warn">
              {e.unverified.length} unverified value(s):{" "}
              {e.unverified.map((u) => u.path).join(", ")}
            </p>
          )}
          {(e.disputed ?? []).length > 0 && (
            <ul className="warn">
              {e.disputed!.map((d) => (
                <li key={d.path}>
                  <code>{d.path}</code>: {d.todo}
                </li>
              ))}
            </ul>
          )}
          {homeMultiplier(e.profile) &&
            !(e.profile.asset_taxes as Record<string, unknown> | undefined)?.home_base_amount && (
              <p className="warn">
                Grundsteuermessbetrag not entered: property tax for a home here is unknown (copy the
                profile, or edit the plan&apos;s copy, to enter it).
              </p>
            )}
          {e.assumptions.length > 0 && (
            <ul className="muted">
              {e.assumptions.map((a) => (
                <li key={a}>Assumption: {a}</li>
              ))}
            </ul>
          )}
          <div className="actions">
            <button
              type="button"
              onClick={() =>
                setEditing({
                  profile: {
                    ...e.profile,
                    id: `${e.profile.id}-copy`,
                    name: `${e.profile.name} (copy)`,
                  },
                  isNew: true,
                })
              }
            >
              Copy
            </button>
            {!e.builtin && (
              <>
                <button
                  type="button"
                  onClick={() => setEditing({ profile: e.profile, isNew: false })}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => remove.mutate(e.profile.id)}
                >
                  Delete
                </button>
              </>
            )}
          </div>
          <details>
            <summary>Values and sources</summary>
            <Sources profile={e.profile} />
          </details>
        </section>
      ))}
    </div>
  );
}
