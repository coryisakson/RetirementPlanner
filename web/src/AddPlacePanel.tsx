import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  checkLocationReply,
  createLocation,
  fetchAiKit,
  type AiKit,
  type CheckReport,
  type PlaceLevel,
  type PlaceRequest,
} from "./api";
import { show, sourcedLeaves } from "./sourcedLeaves";
import { countryName, placeTitle, valueLabel } from "./placeLabels";
import { countries, currencyOf, regionName, regionsOf } from "./placeLists";
import { addToPlanHref } from "./placesRoute";

function downloadJson(name: string, data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const OTHER = "__other__";

interface Where {
  country: string;
  region: string;
  /** The region is typed (the country has no list, or "Other" was picked). */
  typed: boolean;
  town: string;
  /** null: the country's usual currency. */
  currency: string | null;
}

/** The request for the server: the level follows from the town and region boxes. */
export function placeRequest(w: Where): PlaceRequest {
  const region = w.region.trim();
  const town = w.town.trim();
  const level: PlaceLevel = town ? "city" : region ? "state" : "country";
  const area = region ? regionName(w.country, region) : countryName(w.country);
  const currency = (w.currency ?? currencyOf(w.country) ?? "").trim().toUpperCase();
  return {
    place: town ? `${town}, ${area}` : area,
    level,
    country: w.country,
    region: region || undefined,
    currency: currency || undefined,
  };
}

/** Ask an AI chat (locations-ui.md §2.6): which place, copy the request, paste the reply, then
 * the check, one step at a time. "Save to my places" saves the checked place as it is (no JSON
 * step); with a plan open it can also go straight into that plan. */
export default function AddPlacePanel({
  plan,
  onClose,
  onSaved,
}: {
  plan: number | null;
  onClose: () => void;
  /** Saved to the library (and not sent into the plan): the line to show there. */
  onSaved: (text: string) => void;
}) {
  const client = useQueryClient();
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [where, setWhere] = useState<Where>({
    country: "",
    region: "",
    typed: false,
    town: "",
    currency: null,
  });
  const [kit, setKit] = useState<AiKit | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [showPrompt, setShowPrompt] = useState(false);
  const [reply, setReply] = useState("");
  const [report, setReport] = useState<CheckReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (patch: Partial<Where>) => {
    setWhere((w) => ({ ...w, ...patch }));
    setKit(null);
    setCopyNote(null);
    setShowPrompt(false);
  };
  const regions = regionsOf(where.country);
  const usual = where.country ? currencyOf(where.country) : null;
  const currency = where.currency ?? usual ?? "";
  const ready = where.country !== "" && /^[A-Za-z]{3}$/.test(currency.trim());

  const loadKit = async (): Promise<AiKit | null> => {
    setError(null);
    try {
      const k = kit ?? (await fetchAiKit(placeRequest(where)));
      setKit(k);
      return k;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not build the request.");
      return null;
    }
  };

  const copyPrompt = async () => {
    const k = await loadKit();
    if (!k) return;
    try {
      await navigator.clipboard.writeText(k.prompt);
      setCopyNote("Request copied. Paste it into your AI chat.");
    } catch {
      setCopyNote("Could not use the clipboard: select the request below and copy it.");
      setShowPrompt(true);
    }
  };

  const downloadSchema = async () => {
    const k = await loadKit();
    if (k) downloadJson("location-profile.schema.json", k.schema);
  };

  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      setReport(await checkLocationReply(reply));
      setStep(4);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not check the reply.");
    } finally {
      setBusy(false);
    }
  };

  const save = async (use: boolean) => {
    if (!report?.profile) return;
    setBusy(true);
    setError(null);
    try {
      const made = await createLocation(report.profile);
      await client.invalidateQueries({ queryKey: ["locations"] });
      if (use && plan !== null) window.location.hash = addToPlanHref(plan, made.profile.id);
      else onSaved(`${placeTitle(made.profile)} saved to your places.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the place.");
    } finally {
      setBusy(false);
    }
  };

  const problem = error && (
    <p role="alert" className="error">
      {error}
    </p>
  );

  if (step === 1)
    return (
      <section aria-label="Ask an AI chat" className="ai-steps">
        <h4>Step 1 of 3 · Which place?</h4>
        <label className="field">
          Country
          <select
            value={where.country}
            onChange={(e) => set({ country: e.target.value, region: "", typed: false })}
          >
            <option value="">Choose…</option>
            {countries().map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {where.country && regions.length > 0 && (
          <label className="field">
            State or region (optional)
            <select
              value={where.typed ? OTHER : where.region}
              onChange={(e) =>
                e.target.value === OTHER
                  ? set({ region: "", typed: true })
                  : set({ region: e.target.value, typed: false })
              }
            >
              <option value="">The whole country</option>
              {regions.map(([v, name]) => (
                <option key={v} value={v}>
                  {name}
                </option>
              ))}
              <option value={OTHER}>Another region (type it)</option>
            </select>
          </label>
        )}
        {where.country && (regions.length === 0 || where.typed) && (
          <label className="field">
            {regions.length ? "Region name" : "State or region (optional)"}
            <input
              value={where.region}
              maxLength={40}
              onChange={(e) => set({ region: e.target.value })}
            />
          </label>
        )}
        {where.country && (
          <label className="field">
            Town (only if it has its own tax or very different costs)
            <input value={where.town} onChange={(e) => set({ town: e.target.value })} />
          </label>
        )}
        {where.country && usual && (
          <p className="muted">
            Currency: {currency.toUpperCase() || "none"}
            {where.currency === null ? " (from the country)" : ""}
          </p>
        )}
        {where.country && (
          <details className="fold" open={!usual}>
            <summary>Change currency</summary>
            <label className="field">
              Currency (3-letter code)
              <input
                value={currency}
                maxLength={3}
                onChange={(e) => set({ currency: e.target.value.toUpperCase() })}
              />
            </label>
          </details>
        )}
        <div className="drawer-foot sheet-foot">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" disabled={!ready} onClick={() => setStep(2)}>
            Next
          </button>
        </div>
      </section>
    );

  if (step === 2)
    return (
      <section aria-label="Ask an AI chat" className="ai-steps">
        <h4>Step 2 of 3 · Ask your AI chat</h4>
        <p>
          For <strong>{placeRequest(where).place}</strong>
        </p>
        <ol>
          <li>
            <button type="button" onClick={() => void copyPrompt()}>
              Copy the request
            </button>
          </li>
          <li>Paste it into any AI chat you use.</li>
          <li>Come back here with its reply.</li>
        </ol>
        <p className="muted">Nothing is sent from this app.</p>
        {copyNote && <p role="status">{copyNote}</p>}
        {kit && (
          <button type="button" className="link" onClick={() => setShowPrompt((v) => !v)}>
            {showPrompt ? "Hide the request" : "Show the request"}
          </button>
        )}
        {kit && showPrompt && (
          <textarea
            aria-label="Request for the AI chat"
            readOnly
            rows={10}
            value={kit.prompt}
            onFocus={(e) => e.currentTarget.select()}
          />
        )}
        <p className="muted small">
          For an AI that takes files:{" "}
          <button type="button" className="link" onClick={() => void downloadSchema()}>
            download the JSON schema
          </button>
          .
        </p>
        {problem}
        <div className="drawer-foot sheet-foot">
          <button type="button" className="secondary" onClick={() => setStep(1)}>
            Back
          </button>
          <button type="button" className="secondary" onClick={() => setStep(3)}>
            Next
          </button>
        </div>
      </section>
    );

  if (step === 3 || !report)
    return (
      <section aria-label="Ask an AI chat" className="ai-steps">
        <h4>Step 3 of 3 · Paste the reply</h4>
        <label className="field">
          AI reply
          <textarea
            rows={12}
            value={reply}
            placeholder="Paste the whole reply here: the place is found in it for you."
            onChange={(e) => {
              setReply(e.target.value);
              setReport(null);
            }}
          />
        </label>
        {problem}
        <div className="drawer-foot sheet-foot">
          <button type="button" className="secondary" onClick={() => setStep(2)}>
            Back
          </button>
          <button type="button" disabled={reply.trim() === "" || busy} onClick={() => void check()}>
            Check
          </button>
        </div>
      </section>
    );

  const found = report.profile ? sourcedLeaves(report.profile).filter((l) => l.value !== null) : [];
  const blocked = report.errors.length > 0 || report.profile === null;
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  return (
    <section aria-label="Ask an AI chat" className="ai-steps">
      <h4>Check result</h4>
      <div aria-label="Reply check report">
        <p>✓ {n(found.length, "value found", "values found")}</p>
        {found.length > 0 && (
          <details className="fold">
            <summary>Values found</summary>
            <ul className="plain-list">
              {found.map((l) => (
                <li key={l.path}>
                  {valueLabel(l.path)}: {show(l.value).slice(0, 80)}
                </li>
              ))}
            </ul>
          </details>
        )}
        {report.unresolved.length > 0 && (
          <>
            <p className="warn">
              ⚠ {n(report.unresolved.length, "value", "values")} still unknown (the runs that need
              them will ask)
            </p>
            <ul>
              {report.unresolved.map((u) => (
                <li key={u.path}>
                  <strong>{u.label}</strong>: {u.affects}
                </li>
              ))}
            </ul>
          </>
        )}
        {report.errors.length > 0 && (
          <>
            <p className="error">✕ {n(report.errors.length, "problem", "problems")}</p>
            <ul className="error">
              {report.errors.map((e, i) => (
                <li key={`${e.path}-${i}`}>
                  <strong>{e.label}</strong>: {e.message}
                </li>
              ))}
            </ul>
            <p className="muted">Ask the AI again, or edit the reply, and check again.</p>
          </>
        )}
        {report.repairs.length > 0 && (
          <details className="fold">
            <summary>Fixed for you ({report.repairs.length})</summary>
            <ul>
              {report.repairs.map((r, i) => (
                <li key={`${r.path}-${i}`}>{r.message}</li>
              ))}
            </ul>
          </details>
        )}
        {!blocked && (
          <p className="warn">
            Values from an AI chat are unverified until you check them against the official page.
          </p>
        )}
      </div>
      {problem}
      <div className="drawer-foot sheet-foot">
        <button type="button" className="secondary" onClick={() => setStep(3)}>
          Back
        </button>
        <button
          type="button"
          className={plan !== null ? "secondary" : undefined}
          disabled={blocked || busy}
          onClick={() => void save(false)}
        >
          Save to my places
        </button>
        {plan !== null && (
          <button type="button" disabled={blocked || busy} onClick={() => void save(true)}>
            Save and use in my plan
          </button>
        )}
      </div>
    </section>
  );
}
