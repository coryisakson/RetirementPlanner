import { useState } from "react";
import {
  checkLocationReply,
  fetchAiKit,
  type AiKit,
  type CheckReport,
  type LocationProfile,
  type PlaceLevel,
  type PlaceRequest,
} from "./api";

const LEVELS: { value: PlaceLevel; label: string }[] = [
  { value: "country", label: "Country" },
  { value: "state", label: "US state (or a region abroad)" },
  { value: "city", label: "City (only if it has its own income tax or very different costs)" },
];

// Currency to suggest when the country changes (an editable default, not a rule).
const CURRENCY: Record<string, string> = {
  US: "USD",
  CA: "CAD",
  GB: "GBP",
  MX: "MXN",
  CH: "CHF",
  AU: "AUD",
  NZ: "NZD",
  JP: "JPY",
  ...Object.fromEntries(
    ["IT", "DE", "FR", "ES", "PT", "NL", "BE", "AT", "IE", "GR", "FI", "CY", "MT", "HR"].map(
      (c) => [c, "EUR"],
    ),
  ),
};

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

/** Add a place by asking an AI chat: form -> copy the prompt -> paste the reply -> check report ->
 * hand the repaired profile to the editor. Nothing is saved until the user saves in the editor. */
export default function AddPlacePanel({ onReview }: { onReview: (p: LocationProfile) => void }) {
  const [form, setForm] = useState<PlaceRequest & { region: string; currency: string }>({
    place: "",
    level: "state",
    country: "US",
    region: "",
    currency: "USD",
  });
  const [kit, setKit] = useState<AiKit | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [showPrompt, setShowPrompt] = useState(false);
  const [reply, setReply] = useState("");
  const [report, setReport] = useState<CheckReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (patch: Partial<typeof form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setKit(null);
    setCopyNote(null);
  };
  const ready = form.place.trim() !== "" && /^[A-Za-z]{2}$/.test(form.country);

  const request = (): PlaceRequest => ({
    place: form.place.trim(),
    level: form.level,
    country: form.country.trim(),
    region: form.region.trim() || undefined,
    currency: form.currency.trim() || undefined,
  });

  const loadKit = async (): Promise<AiKit | null> => {
    setError(null);
    try {
      const k = kit ?? (await fetchAiKit(request()));
      setKit(k);
      return k;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not build the prompt.");
      return null;
    }
  };

  const copyPrompt = async () => {
    const k = await loadKit();
    if (!k) return;
    try {
      await navigator.clipboard.writeText(k.prompt);
      setCopyNote("Prompt copied. Paste it into your AI chat.");
    } catch {
      setCopyNote("Could not use the clipboard: select the prompt below and copy it.");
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
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not check the reply.");
    } finally {
      setBusy(false);
    }
  };

  const blocked = !report || report.errors.length > 0 || report.profile === null;

  return (
    <section aria-label="Add a place with an AI chat">
      <h3>Add a place with an AI chat</h3>
      <p className="help">
        Ask any AI chat to draft the profile, paste its reply here and the app checks it. Anything
        the AI cannot resolve stays unknown instead of guessed.
      </p>
      <p className="warn">
        Values from an AI chat are unverified and are saved as unverified: check them against the
        official pages before you rely on them.
      </p>

      <h4>Step 1: the place</h4>
      <div className="row">
        <label className="field">
          Place name
          <input
            value={form.place}
            placeholder="Boise, Idaho"
            onChange={(e) => set({ place: e.target.value })}
          />
        </label>
        <label className="field">
          Level
          <select value={form.level} onChange={(e) => set({ level: e.target.value as PlaceLevel })}>
            {LEVELS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="row">
        <label className="field">
          Country (2-letter code)
          <input
            value={form.country}
            maxLength={2}
            onChange={(e) => {
              const country = e.target.value.toUpperCase();
              set({ country, currency: CURRENCY[country] ?? form.currency });
            }}
          />
        </label>
        <label className="field">
          State or province code (optional)
          <input
            value={form.region}
            placeholder="ID"
            onChange={(e) => set({ region: e.target.value.toUpperCase() })}
          />
        </label>
        <label className="field">
          Currency (3-letter code)
          <input
            value={form.currency}
            maxLength={3}
            onChange={(e) => set({ currency: e.target.value.toUpperCase() })}
          />
        </label>
      </div>

      <h4>Step 2: copy the prompt</h4>
      <div className="actions">
        <button type="button" disabled={!ready} onClick={() => void copyPrompt()}>
          Copy the prompt
        </button>
        <button
          type="button"
          className="secondary"
          disabled={!ready}
          onClick={() => void downloadSchema()}
        >
          Download the JSON schema
        </button>
        {kit && (
          <button type="button" className="secondary" onClick={() => setShowPrompt((v) => !v)}>
            {showPrompt ? "Hide the prompt" : "Show the prompt"}
          </button>
        )}
      </div>
      {copyNote && <p role="status">{copyNote}</p>}
      {kit && showPrompt && (
        <textarea
          aria-label="Prompt for the AI chat"
          readOnly
          rows={10}
          value={kit.prompt}
          onFocus={(e) => e.currentTarget.select()}
        />
      )}

      <h4>Step 3: paste the AI&apos;s reply</h4>
      <label className="field">
        AI reply
        <textarea
          rows={8}
          value={reply}
          placeholder="Paste the whole reply here: the JSON is found for you."
          onChange={(e) => {
            setReply(e.target.value);
            setReport(null);
          }}
        />
      </label>
      <div className="actions">
        <button type="button" disabled={reply.trim() === "" || busy} onClick={() => void check()}>
          Check reply
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      {report && (
        <div aria-label="Reply check report">
          <h4>Step 4: the check</h4>
          <h5>Fixed for you</h5>
          {report.repairs.length === 0 ? (
            <p className="muted">Nothing needed fixing.</p>
          ) : (
            <ul>
              {report.repairs.map((r, i) => (
                <li key={`${r.path}-${i}`}>
                  <code>{r.path}</code>: {r.message}
                </li>
              ))}
            </ul>
          )}
          <h5>Still unknown (blocks only runs that need them)</h5>
          {report.unresolved.length === 0 ? (
            <p className="muted">Nothing left unknown.</p>
          ) : (
            <ul>
              {report.unresolved.map((u) => (
                <li key={u.path}>
                  <code>{u.path}</code>: {u.affects}
                </li>
              ))}
            </ul>
          )}
          <h5>Problems to fix</h5>
          {report.errors.length === 0 ? (
            <p className="muted">No problems.</p>
          ) : (
            <ul className="error">
              {report.errors.map((e, i) => (
                <li key={`${e.path}-${i}`}>
                  <code>{e.path}</code>: {e.message}
                </li>
              ))}
            </ul>
          )}
          <div className="actions">
            <button
              type="button"
              disabled={blocked}
              onClick={() => report.profile && onReview(report.profile)}
            >
              Review and create
            </button>
            {report.errors.length > 0 && (
              <span className="muted">
                Fix the problems (ask the AI again, or edit the reply) and check again.
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
