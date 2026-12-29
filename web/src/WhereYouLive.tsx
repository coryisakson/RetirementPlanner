import { useEffect, useId, useState, type KeyboardEvent } from "react";
import type { HomePlan, LocationProfile, LocationSegment, Scenario } from "./api";
import { planEnd } from "./costWarnings";
import Drawer from "./Drawer";
import { FeieSegmentFields } from "./FeiePanel";
import { Check, Field, WithHelp } from "./FormFields";

// Where you live as "Now" plus moves (locations-ui.md §2.0-§3, slice L-S3). No schema change:
// Now is the saved entry in force in the start year, else `scenario.location`; moves are the
// other saved entries. A move's year must sit strictly between its neighbours, so the list is
// never re-ordered and no two moves can start in the same year from an edit made here.

const UNDO_MS = 5000;

const nameOf = (p: LocationProfile | undefined, id: string) => (p ? p.name || p.id : id);

/** A saved entry and its index in the saved list (the list is never re-ordered here). */
export interface Entry {
  seg: LocationSegment;
  index: number;
}

/** The saved entries by start year (a stable sort: equal years keep their saved order). */
export function sortedEntries(s: Scenario): Entry[] {
  return (s.location_timeline ?? [])
    .map((seg, index) => ({ seg, index }))
    .sort((a, b) => a.seg.start_year - b.seg.start_year || a.index - b.index);
}

/** The position in `entries` of the entry in force in the start year, or -1 (then the plan's own
 * place is Now). */
export function nowPosition(s: Scenario, entries: Entry[]): number {
  let at = -1;
  entries.forEach((e, i) => {
    if (e.seg.start_year <= s.start_year) at = i;
  });
  return at;
}

/** The place the household lives at in `year` (by id), or "" when there is none. */
export function placeIdAt(s: Scenario, year: number): string {
  let id = s.location?.id ?? "";
  for (const e of sortedEntries(s)) if (e.seg.start_year <= year) id = e.seg.location_id;
  return id;
}

/** A run of years with the same key: `to` is undefined when it runs to the plan's end. */
export interface Stretch {
  key: string;
  from: number;
  to: number | undefined;
}

/** The runs of consecutive years from the start year to the plan's end where `key(year)` is the
 * same non-null value. Without a plan end, the years after the last saved change run onward. */
export function stretches(s: Scenario, key: (year: number) => string | null): Stretch[] {
  const end = planEnd(s);
  const last =
    end ??
    Math.max(
      s.start_year,
      ...(s.location_timeline ?? []).map((x) => x.start_year),
      s.home?.sold_year ?? 0,
    ) + 1;
  const out: Stretch[] = [];
  for (let y = s.start_year; y <= last; y++) {
    const k = key(y);
    const run = out.at(-1);
    if (k !== null && run && run.key === k && run.to === y - 1) run.to = y;
    else if (k !== null) out.push({ key: k, from: y, to: y });
  }
  for (const r of out) if (r.to === last) r.to = undefined;
  return out;
}

/** "2026 – 2030", "2031", "2040 onward". */
export const yearsText = (r: Stretch) =>
  `${r.from}${r.to === undefined ? " onward" : r.to === r.from ? "" : ` – ${r.to}`}`;

/** The home is still owned in `year` (it is sold at the start of its sale year). */
const homeOwned = (h: HomePlan, year: number) => h.sold_year == null || year < h.sold_year;

/** The runs of years the household lives somewhere other than the home while still owning it,
 * keyed by the place it lives at (the home's own property tax is charged in those years). */
export function homeAway(s: Scenario): Stretch[] {
  const h = s.home;
  if (!h) return [];
  return stretches(s, (y) => {
    const at = placeIdAt(s, y);
    return at && at !== h.location_id && homeOwned(h, y) ? at : null;
  });
}

/** One line on a row that moves away from the home, saying what happens to it; null when there
 * is no home, the row is at the home's place, or the home is sold before the row starts. */
export function homeFate(
  s: Scenario,
  seg: LocationSegment,
  name: (id: string) => string,
): string | null {
  const h = s.home;
  if (!h || seg.location_id === h.location_id) return null;
  const sold = h.sold_year ?? null;
  if (sold !== null && sold < seg.start_year) return null;
  const where = `Home in ${name(h.location_id)}`;
  if (sold === seg.start_year) {
    const acct = s.accounts.find((a) => a.account.id === h.sale_proceeds_to)?.account;
    const share = Number(h.sale_reinvest_pct ?? "1");
    const into = acct
      ? `${share < 1 ? `${Number((share * 100).toFixed(2))}% of the ` : ""}money into ${acct.name || acct.id}`
      : "money spent";
    return `${where}: sold in ${sold}, ${into}`;
  }
  return `${where}: kept${sold !== null ? ` until its sale in ${sold}` : ""} ${AWAY}`;
}

const AWAY = "(property tax still charged while you're away)";

/** Why a move at sorted position `pos` cannot start in `year`, or null. It must start after the
 * entry before it (and after the start year) and before the entry after it, inside the plan. */
export function moveYearProblem(
  s: Scenario,
  entries: Entry[],
  pos: number,
  year: number | null,
): string | null {
  if (year === null || !Number.isInteger(year)) return "Enter a year, like 2031.";
  const prev = pos > 0 ? entries[pos - 1].seg.start_year : null;
  const next = entries[pos + 1]?.seg.start_year;
  const end = planEnd(s);
  if (year <= s.start_year)
    return `A move starts after ${s.start_year}, the plan's first year. To change where you live then, change Now.`;
  if (prev !== null && prev > s.start_year && year <= prev)
    return `Move it after ${prev} or delete the ${prev} move first.`;
  if (next !== undefined && year >= next)
    return `Move it before ${next} or delete the ${next} move first.`;
  if (end !== undefined && year > end) return `The plan ends in ${end}.`;
  return null;
}

/** "Allowed: 2027 – 2034" for a move at sorted position `pos`. */
function allowedYears(s: Scenario, entries: Entry[], pos: number): string {
  const prev = pos > 0 ? Math.max(entries[pos - 1].seg.start_year, s.start_year) : s.start_year;
  const next = entries[pos + 1]?.seg.start_year;
  const end = planEnd(s);
  const last = next !== undefined ? next - 1 : end;
  return `Allowed: ${prev + 1}${last === undefined ? " onward" : ` – ${last}`}.`;
}

/** Why a new move cannot start in `year`, or null: after the start year, inside the plan, and in
 * a year no move starts in. */
export function newMoveYearProblem(s: Scenario, year: number | null): string | null {
  const end = planEnd(s);
  if (
    year === null ||
    !Number.isInteger(year) ||
    year <= s.start_year ||
    (end !== undefined && year > end)
  )
    return `Enter a year from ${s.start_year + 1}${end === undefined ? " on" : ` to ${end}`}.`;
  if ((s.location_timeline ?? []).some((x) => x.start_year === year))
    return `A move already starts in ${year}.`;
  return null;
}

/** Why a move to `placeId` in `year` would repeat its neighbour's place, or null (decision D-L3:
 * two moves in a row to the same place are blocked here). `skip` is the saved index of the move
 * being edited. */
export function samePlaceProblem(
  s: Scenario,
  year: number,
  placeId: string,
  places: LocationProfile[],
  skip?: number,
): string | null {
  const others = sortedEntries(s).filter((e) => e.index !== skip);
  let before = s.location?.id ?? "";
  for (const e of others) if (e.seg.start_year < year) before = e.seg.location_id;
  const after = others.find((e) => e.seg.start_year > year);
  const name = (id: string) =>
    nameOf(
      places.find((p) => p.id === id),
      id,
    );
  if (before === placeId) return `You already live in ${name(placeId)} then.`;
  if (after?.seg.location_id === placeId)
    return `You already move to ${name(placeId)} in ${after.seg.start_year}.`;
  return null;
}

/** A year box that commits on blur or Enter, never per keystroke (typing "2031" passes through
 * 2, 20 and 203). `onCommit` returns the problem to show, or null when it took the year. */
export function YearField({
  label,
  ariaLabel,
  value,
  help,
  hint,
  onCommit,
}: {
  label: string;
  ariaLabel: string;
  value: number | null;
  help: string;
  hint: string;
  onCommit: (year: number | null) => string | null;
}) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const [problem, setProblem] = useState<string | null>(null);
  // The box follows the model when it changes from outside (a quick pick, undo).
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(value === null ? "" : String(value));
  }
  const commit = () => {
    const t = text.trim();
    const year = t === "" ? null : /^\d{1,4}$/.test(t) ? Number(t) : NaN;
    setProblem(onCommit(year));
  };
  return (
    <Field label={label} help={help}>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label={ariaLabel}
        aria-invalid={problem ? true : undefined}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
        }}
      />
      <span className={problem ? "field-error" : "muted small"} role="status">
        {problem ?? hint}
      </span>
    </Field>
  );
}

/** The plan's places first, then the library's others ("From the library"). */
export function PlacePicker({
  ariaLabel,
  value,
  places,
  library,
  onPick,
}: {
  ariaLabel: string;
  value: string;
  places: LocationProfile[];
  library: LocationProfile[];
  onPick: (id: string) => void;
}) {
  const more = library.filter((p) => !places.some((x) => x.id === p.id));
  return (
    <select aria-label={ariaLabel} value={value} onChange={(e) => onPick(e.target.value)}>
      <option value="">Choose a place…</option>
      <optgroup label="In this plan">
        {places.map((p) => (
          <option key={p.id} value={p.id}>
            {nameOf(p, p.id)}
          </option>
        ))}
      </optgroup>
      {more.length > 0 && (
        <optgroup label="From the library">
          {more.map((p) => (
            <option key={p.id} value={p.id}>
              {nameOf(p, p.id)}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

/** "Alex 63 · Sam 61" in `year` (people without a birth date are left out). */
function agesIn(s: Scenario, year: number): string {
  return [s.taxpayer, ...(s.spouse ? [s.spouse] : [])]
    .filter((p) => /^\d{4}/.test(p.birth_date ?? ""))
    .map(
      (p, i) =>
        `${p.name || (i ? "your spouse" : "you")} ${year - Number(p.birth_date.slice(0, 4))}`,
    )
    .join(" · ")
    .replace(/^./, (c) => `Ages then: ${c}`);
}

/** Join the non-empty parts as sentences ("Ages then: Alex 63." + "Allowed: 2027 – 2034."). */
const sentences = (...parts: string[]) =>
  parts
    .filter(Boolean)
    .map((p) => (/[.!?]$/.test(p) ? p : `${p}.`))
    .join(" ");

/** Quick picks for a new move: the first full year after each retirement, and each 65th year. */
function quickPicks(s: Scenario): [string, number][] {
  const out: [string, number][] = [];
  [s.taxpayer, ...(s.spouse ? [s.spouse] : [])].forEach((p, i) => {
    const [retires, turns] = p.name
      ? [`When ${p.name} retires`, `${p.name} turns 65`]
      : i
        ? ["When your spouse retires", "Your spouse turns 65"]
        : ["When you retire", "You turn 65"];
    const d = p.retirement_date ?? "";
    if (/^\d{4}-\d{2}-\d{2}/.test(d)) {
      const y = Number(d.slice(0, 4));
      out.push([retires, d.slice(5, 10) === "01-01" ? y : y + 1]);
    }
    if (/^\d{4}/.test(p.birth_date ?? "")) out.push([turns, Number(p.birth_date.slice(0, 4)) + 65]);
  });
  return out.filter(([, y]) => !newMoveYearProblem(s, y));
}

type Sheet = { kind: "now" } | { kind: "add"; placeId?: string } | { kind: "edit"; index: number };

/** Now and the moves: one row each, opening a sheet; a desktop year strip above them. */
export default function WhereYouLive({
  scenario,
  library,
  onChange,
  moveTo = null,
}: {
  scenario: Scenario;
  /** The library's places (to add from a picker). */
  library: LocationProfile[];
  onChange: (s: Scenario) => void;
  /** Open "Add a move" with this place picked ("Add a move there"); `n` asks again. */
  moveTo?: { placeId: string; n: number } | null;
}) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [askedMove, setAskedMove] = useState(moveTo);
  if (moveTo !== askedMove) {
    setAskedMove(moveTo);
    if (moveTo) setSheet({ kind: "add", placeId: moveTo.placeId });
  }
  const [undo, setUndo] = useState<{ prior: LocationSegment[]; text: string } | null>(null);
  useEffect(() => {
    if (undo === null) return;
    const t = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [undo]);

  const places = planPlaces(scenario);
  const byId = (id: string) => places.find((p) => p.id === id) ?? library.find((p) => p.id === id);
  const name = (id: string) => nameOf(byId(id), id);
  const timeline = scenario.location_timeline ?? [];
  const entries = sortedEntries(scenario);
  const nowPos = nowPosition(scenario, entries);
  const now = nowPos >= 0 ? entries[nowPos] : null;
  const nowId = now ? now.seg.location_id : (scenario.location?.id ?? "");
  const moves = entries.map((e, pos) => ({ ...e, pos })).filter(({ pos }) => pos !== nowPos);
  const firstMove = moves.find((m) => m.seg.start_year > scenario.start_year);
  const until = (pos: number) => {
    const next = entries[pos + 1]?.seg.start_year;
    return next === undefined ? "onward" : next - 1;
  };
  const nowYears = `${scenario.start_year}${firstMove ? ` – ${firstMove.seg.start_year - 1}` : " onward"}`;

  /** `s` with the place in its locations (a library place is copied in when picked). The plan's
   * own place is copied too when missing: the server checks timeline places against `locations`. */
  const withPlace = (s: Scenario, id: string): Scenario => {
    const list = s.locations ?? [];
    if (list.some((p) => p.id === id)) return s;
    const p = s.location?.id === id ? s.location : byId(id);
    return p ? { ...s, locations: [...list, p] } : s;
  };
  // With no entry in the start year, Now's tax settings (SOFA, FEIE) are shown on an entry for
  // the plan's own place; the first setting changed saves that entry at the start of the timeline.
  const nowSeg: LocationSegment | null =
    !now && nowId ? { location_id: nowId, start_year: scenario.start_year } : null;
  const nowEntry: Entry | null = now ?? (nowSeg ? { seg: nowSeg, index: 0 } : null);
  const nowScenario = nowSeg ? { ...scenario, location_timeline: [nowSeg, ...timeline] } : scenario;
  const setNowSeg = (index: number, seg: LocationSegment) =>
    now
      ? setSeg(index, seg)
      : onChange(
          withPlace({ ...scenario, location_timeline: [seg, ...timeline] }, seg.location_id),
        );
  const setSeg = (index: number, seg: LocationSegment) =>
    onChange({ ...scenario, location_timeline: timeline.map((x, j) => (j === index ? seg : x)) });

  const changeNow = (id: string): string | null => {
    if (!id) return "Choose a place.";
    const next = entries[nowPos + 1];
    if (next && next.seg.location_id === id && next.seg.start_year > scenario.start_year)
      return `You already move to ${name(id)} in ${next.seg.start_year}.`;
    if (now) {
      onChange(
        withPlace(
          {
            ...scenario,
            location_timeline: timeline.map((x, j) =>
              j === now.index ? { ...x, location_id: id } : x,
            ),
          },
          id,
        ),
      );
      return null;
    }
    const p = byId(id);
    if (!p) return "Choose a place.";
    // The old place stays in the plan: a home, a property or the domicile may still point at it.
    const old = scenario.location;
    const list = scenario.locations ?? [];
    const kept = old && !list.some((x) => x.id === old.id) ? [...list, old] : list;
    onChange({
      ...scenario,
      location: p,
      locations: kept.some((x) => x.id === id) ? kept : [...kept, p],
    });
    return null;
  };

  const remove = (index: number) => {
    const pos = entries.findIndex((e) => e.index === index);
    const seg = timeline[index];
    const before = pos > 0 ? entries[pos - 1].seg.location_id : (scenario.location?.id ?? "");
    const next = entries[pos + 1]?.seg.start_year;
    const runs = next === undefined ? "onward" : `to ${next - 1}`;
    setUndo({
      prior: timeline,
      text: `Move to ${name(seg.location_id)} removed.${before ? ` ${name(before)} now runs ${runs}.` : ""}`,
    });
    setSheet(null);
    onChange({ ...scenario, location_timeline: timeline.filter((_, j) => j !== index) });
  };

  const consequence = (seg: LocationSegment, pos: number): string[] => {
    const out: string[] = [];
    const p = byId(seg.location_id);
    if (p?.special_regime)
      out.push(`${p.special_regime.name}, when every item on its checklist is ticked`);
    const claim = Object.entries(seg.feie ?? {})
      .filter(([, c]) => c?.claim_feie)
      .map(([o]) =>
        o === "spouse" ? scenario.spouse?.name || "your spouse" : scenario.taxpayer.name || "you",
      );
    if (claim.length) out.push(`Foreign wages excluded (FEIE): ${claim.join(", ")}`);
    if (seg.sofa_exemption) out.push("US forces (SOFA) status");
    if (pos > 0 && entries[pos - 1].seg.location_id === seg.location_id)
      out.push(`(tax settings change in ${seg.start_year})`);
    const fate = homeFate(
      scenario,
      { ...seg, start_year: Math.max(seg.start_year, scenario.start_year) },
      name,
    );
    if (fate) out.push(fate);
    return out;
  };
  const rowProblem = (e: Entry, pos: number): string | null => {
    if (!byId(e.seg.location_id)) return "Its place is not in this plan";
    const twin = entries.some((x, j) => j !== pos && x.seg.start_year === e.seg.start_year);
    if (twin) return `Two moves start in ${e.seg.start_year}. Fix: change one year.`;
    if (pos !== nowPos && e.seg.start_year <= scenario.start_year)
      return `Starts in ${e.seg.start_year}, before the plan: it counts for no year.`;
    return null;
  };

  const editing = sheet?.kind === "edit" ? entries.find((e) => e.index === sheet.index) : undefined;

  return (
    <div className="where-you-live">
      <YearStrip scenario={scenario} name={name} />
      <ul className="move-rows" aria-label="Where you live, year by year">
        <li>
          <button
            type="button"
            className="move-row"
            aria-label={`Now: ${nowId ? name(nowId) : "no place chosen"}, ${nowYears}. Change`}
            onClick={() => setSheet({ kind: "now" })}
          >
            <span className="move-when">Now</span>
            <span className="move-place">
              {nowId ? name(nowId) : "No place chosen: US federal tax only"}
            </span>
            <span className="move-years">{nowYears}</span>
            <span className="move-open">Change</span>
            {now && now.seg.start_year < scenario.start_year && (
              <span className="move-note muted">
                (entered as {now.seg.start_year}, counts from {scenario.start_year})
              </span>
            )}
            {(now
              ? consequence(now.seg, nowPos)
              : nowId
                ? [
                    homeFate(
                      scenario,
                      { location_id: nowId, start_year: scenario.start_year },
                      name,
                    ),
                  ]
                : []
            )
              .filter((c): c is string => !!c)
              .map((c) => (
                <span key={c} className="move-note muted">
                  {c}
                </span>
              ))}
          </button>
          {now && rowProblem(now, nowPos) && (
            <p className="warn move-problem" data-row-invalid="">
              ⚠ {rowProblem(now, nowPos)}
            </p>
          )}
        </li>
        {moves.map(({ seg, index, pos }) => {
          const repeat = pos > 0 && entries[pos - 1].seg.location_id === seg.location_id;
          const years = `${seg.start_year}${until(pos) === "onward" ? " onward" : ` – ${until(pos)}`}`;
          const problem = rowProblem({ seg, index }, pos);
          return (
            <li key={index}>
              <button
                type="button"
                className="move-row"
                aria-label={`Move in ${seg.start_year}: ${name(seg.location_id)}, ${years}`}
                onClick={() => setSheet({ kind: "edit", index })}
              >
                <span className="move-when">
                  {repeat ? `Change in ${seg.start_year}` : `Move in ${seg.start_year}`}
                </span>
                <span className="move-place">{name(seg.location_id)}</span>
                <span className="move-years">{years}</span>
                <span className="move-open" aria-hidden="true">
                  ›
                </span>
                {consequence(seg, pos).map((c) => (
                  <span key={c} className="move-note muted">
                    {c}
                  </span>
                ))}
              </button>
              {problem && (
                <p className="warn move-problem" data-row-invalid="">
                  ⚠ {problem}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {undo && (
        <p className="muted undo-toast" role="status">
          {undo.text}{" "}
          <button
            type="button"
            className="link"
            onClick={() => {
              onChange({ ...scenario, location_timeline: undo.prior });
              setUndo(null);
            }}
          >
            Undo
          </button>
        </p>
      )}
      <button
        type="button"
        className="secondary add-move"
        disabled={places.length === 0 && library.length === 0}
        onClick={() => setSheet({ kind: "add" })}
      >
        Add a move
      </button>

      {sheet?.kind === "now" && (
        <Drawer title="Where you live now" onClose={() => setSheet(null)}>
          <NowSheet
            scenario={nowScenario}
            nowId={nowId}
            places={places}
            library={library}
            entry={nowEntry}
            byId={byId}
            onPick={changeNow}
            onSeg={setNowSeg}
            onDone={() => setSheet(null)}
          />
        </Drawer>
      )}
      {sheet?.kind === "add" && (
        <AddMoveSheet
          initialPlace={sheet.placeId ?? ""}
          scenario={scenario}
          places={places}
          library={library}
          byId={byId}
          name={name}
          onCancel={() => setSheet(null)}
          onAdd={(seg, home) => {
            const next = [...timeline];
            const at = next.findIndex((x) => x.start_year > seg.start_year);
            next.splice(at < 0 ? next.length : at, 0, seg);
            onChange(
              withPlace(
                { ...scenario, location_timeline: next, ...(home ? { home } : {}) },
                seg.location_id,
              ),
            );
            setSheet(null);
          }}
        />
      )}
      {editing && (
        <Drawer
          title={`Move to ${name(editing.seg.location_id)}, ${editing.seg.start_year}`}
          onClose={() => setSheet(null)}
        >
          <MoveFields
            scenario={scenario}
            entries={entries}
            entry={editing}
            places={places}
            library={library}
            byId={byId}
            name={name}
            onSet={(seg, s = scenario) =>
              onChange({
                ...s,
                location_timeline: timeline.map((x, j) => (j === editing.index ? seg : x)),
              })
            }
            withPlace={withPlace}
          />
          <div className="drawer-foot sheet-foot">
            <button type="button" className="danger-text" onClick={() => remove(editing.index)}>
              Delete move
            </button>
            <button type="button" onClick={() => setSheet(null)}>
              Done
            </button>
          </div>
        </Drawer>
      )}
    </div>
  );
}

/** The places a home, a property or the domicile can be at: the plan's copies, plus the plan's
 * own location when it is not one of them (the engine accepts it there too). */
export function planPlaces(scenario: Scenario): LocationProfile[] {
  const list = scenario.locations ?? [];
  const own = scenario.location;
  return own && !list.some((p) => p.id === own.id) ? [...list, own] : list;
}

/** The SOFA box and the FEIE block of one saved entry (each only when it applies). */
function TaxSettings({
  scenario,
  entry,
  profile,
  onSeg,
}: {
  scenario: Scenario;
  entry: Entry;
  profile: LocationProfile | undefined;
  onSeg: (seg: LocationSegment) => void;
}) {
  const { seg, index } = entry;
  return (
    <>
      {(profile?.country === "DE" || seg.sofa_exemption) && (
        <Check
          label="US forces (SOFA) status: no German health premiums or German income tax in these years"
          help="timeline.sofa"
          ariaLabel={`Move ${index + 1} SOFA exemption`}
          checked={seg.sofa_exemption ?? false}
          onChange={(on) => onSeg({ ...seg, sofa_exemption: on })}
        />
      )}
      <FeieSegmentFields scenario={scenario} index={index} profile={profile} onChange={onSeg} />
    </>
  );
}

/** The home question asks only when there is a home, the move goes elsewhere and the home is not
 * sold before the move. */
const asksHome = (
  s: Scenario,
  placeId: string,
  year: number | null,
): s is Scenario & {
  home: HomePlan;
} =>
  !!s.home &&
  !!placeId &&
  year !== null &&
  placeId !== s.home.location_id &&
  (s.home.sold_year == null || s.home.sold_year >= year);

/** Keep or sell the home in the move year ("Rent it out" waits on owner decision D-L4). Selling
 * spends the money unless "Put the money into an account" is ticked (off by default). */
function HomeQuestion({
  scenario,
  home,
  year,
  name,
  sell,
  into,
  onSell,
  onInto,
}: {
  scenario: Scenario;
  home: HomePlan;
  year: number;
  name: (id: string) => string;
  sell: boolean;
  into: string | null;
  onSell: (sell: boolean) => void;
  onInto: (account: string | null) => void;
}) {
  const group = useId();
  const sinks = scenario.accounts.filter((a) => ["taxable", "cash"].includes(a.account.kind));
  const later = home.sold_year != null && home.sold_year > year ? home.sold_year : null;
  const acct = sinks.find((a) => a.account.id === into)?.account;
  return (
    <fieldset className="home-question">
      <legend>Your home in {name(home.location_id)} when you move</legend>
      <WithHelp help="move.home_keep" label="Keep the home">
        <label className="check">
          <input type="radio" name={group} checked={!sell} onChange={() => onSell(false)} />
          Keep it{later !== null ? ` until its sale in ${later}` : ""} {AWAY}
        </label>
      </WithHelp>
      <WithHelp help="move.home_sell" label="Sell the home">
        <label className="check">
          <input type="radio" name={group} checked={sell} onChange={() => onSell(true)} />
          Sell it in {year}
        </label>
      </WithHelp>
      {sell && sinks.length > 0 && (
        <Check
          label="Put the money into an account"
          help="sale.proceeds"
          checked={into !== null}
          onChange={(on) => onInto(on ? sinks[0].account.id : null)}
        />
      )}
      {sell && into !== null && (
        <select
          aria-label="Account for the sale money"
          value={into}
          onChange={(e) => onInto(e.target.value)}
        >
          {!acct && <option value={into}>Choose an account…</option>}
          {sinks.map((a) => (
            <option key={a.account.id} value={a.account.id}>
              {a.account.name || a.account.id}
            </option>
          ))}
        </select>
      )}
      {sell && (
        <p className="muted small">
          {acct
            ? `The money from the sale goes into ${acct.name || acct.id} at the end of ${year}.`
            : `The money from the sale is spent in ${year}, as extra spending.`}
        </p>
      )}
    </fieldset>
  );
}

/** One honest line about housing at the new place: there is no rent input. */
function HousingLine({ profile }: { profile: LocationProfile | undefined }) {
  if (!profile) return null;
  const pct = Number((Number(profile.living_cost?.multiplier ?? "1") * 100).toFixed(2));
  return (
    <p className="muted help">
      Rent at the new place is counted in your spending, times this place&apos;s living costs ({pct}
      %). Buying there: add it as an Other property on the Housing tab.
    </p>
  );
}

function NowSheet({
  scenario,
  nowId,
  places,
  library,
  entry,
  byId,
  onPick,
  onSeg,
  onDone,
}: {
  scenario: Scenario;
  nowId: string;
  places: LocationProfile[];
  library: LocationProfile[];
  entry: Entry | null;
  byId: (id: string) => LocationProfile | undefined;
  onPick: (id: string) => string | null;
  onSeg: (index: number, seg: LocationSegment) => void;
  onDone: () => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <>
      <Field label="Where you live" help="timeline.location">
        <PlacePicker
          ariaLabel="Where you live now"
          value={nowId}
          places={places}
          library={library}
          onPick={(id) => setProblem(onPick(id))}
        />
        <span className={problem ? "field-error" : "muted small"} role="status">
          {problem ?? `From the start of the plan, ${scenario.start_year}.`}
        </span>
      </Field>
      {entry && (
        <TaxSettings
          scenario={scenario}
          entry={entry}
          profile={byId(entry.seg.location_id)}
          onSeg={(seg) => onSeg(entry.index, seg)}
        />
      )}
      <div className="drawer-foot sheet-foot">
        <button type="button" onClick={onDone}>
          Done
        </button>
      </div>
    </>
  );
}

/** An existing move's fields: applied as they commit (the year on blur or Enter, after its
 * check; the place after the same-place check). */
function MoveFields({
  scenario,
  entries,
  entry,
  places,
  library,
  byId,
  name,
  onSet,
  withPlace,
}: {
  scenario: Scenario;
  entries: Entry[];
  entry: Entry;
  places: LocationProfile[];
  library: LocationProfile[];
  byId: (id: string) => LocationProfile | undefined;
  name: (id: string) => string;
  onSet: (seg: LocationSegment, s?: Scenario) => void;
  withPlace: (s: Scenario, id: string) => Scenario;
}) {
  const { seg, index } = entry;
  const pos = entries.findIndex((e) => e.index === index);
  const [placeProblem, setPlaceProblem] = useState<string | null>(null);
  return (
    <>
      <Field label="Where to?" help="timeline.location">
        <PlacePicker
          ariaLabel={`Move ${index + 1} place`}
          value={seg.location_id}
          places={places}
          library={library}
          onPick={(id) => {
            const p = id
              ? samePlaceProblem(scenario, seg.start_year, id, [...places, ...library], index)
              : "Choose a place.";
            setPlaceProblem(p);
            if (!p) onSet({ ...seg, location_id: id }, withPlace(scenario, id));
          }}
        />
        {placeProblem && (
          <span className="field-error" role="status">
            {placeProblem}
          </span>
        )}
      </Field>
      <YearField
        label="From which year?"
        ariaLabel={`Move ${index + 1} start year`}
        help="timeline.start_year"
        value={seg.start_year}
        hint={sentences(agesIn(scenario, seg.start_year), allowedYears(scenario, entries, pos))}
        onCommit={(year) => {
          if (year === seg.start_year) return null;
          const p = moveYearProblem(scenario, entries, pos, year);
          if (p) return p;
          // A sale chosen here ("Sell it in the move year") follows the move.
          const home = scenario.home;
          const follows =
            home && home.sold_year === seg.start_year && home.location_id !== seg.location_id;
          onSet(
            { ...seg, start_year: year! },
            follows ? { ...scenario, home: { ...home, sold_year: year! } } : scenario,
          );
          return null;
        }}
      />
      {asksHome(scenario, seg.location_id, seg.start_year) && (
        <HomeQuestion
          scenario={scenario}
          home={scenario.home}
          year={seg.start_year}
          name={name}
          sell={scenario.home.sold_year === seg.start_year}
          into={scenario.home.sale_proceeds_to ?? null}
          onSell={(sell) => {
            const sold = scenario.home!.sold_year;
            // Keep clears only this move's sale; a later sale set on the Housing tab stays.
            if (!sell && sold !== seg.start_year) return;
            onSet(seg, {
              ...scenario,
              home: { ...scenario.home!, sold_year: sell ? seg.start_year : null },
            });
          }}
          onInto={(account) =>
            onSet(seg, { ...scenario, home: { ...scenario.home!, sale_proceeds_to: account } })
          }
        />
      )}
      {scenario.home?.location_id !== seg.location_id && (
        <HousingLine profile={byId(seg.location_id)} />
      )}
      <TaxSettings
        scenario={scenario}
        entry={entry}
        profile={byId(seg.location_id)}
        onSeg={(next) => onSet(next)}
      />
    </>
  );
}

/** A new move: a draft with an empty place and year; nothing is written until "Add move". */
function AddMoveSheet({
  initialPlace,
  scenario,
  places,
  library,
  byId,
  name,
  onCancel,
  onAdd,
}: {
  /** The place picked when the sheet opens ("" for none). */
  initialPlace: string;
  scenario: Scenario;
  places: LocationProfile[];
  library: LocationProfile[];
  byId: (id: string) => LocationProfile | undefined;
  name: (id: string) => string;
  onCancel: () => void;
  /** `home` is the home with its sale set, when "Sell it" was chosen. */
  onAdd: (seg: LocationSegment, home?: HomePlan) => void;
}) {
  const [placeId, setPlaceId] = useState(initialPlace);
  const [year, setYear] = useState<number | null>(null);
  const [sell, setSell] = useState(false);
  const [into, setInto] = useState<string | null>(scenario.home?.sale_proceeds_to ?? null);
  const yearProblem = year === null ? null : newMoveYearProblem(scenario, year);
  const placeProblem =
    placeId && year !== null && !yearProblem
      ? samePlaceProblem(scenario, year, placeId, [...places, ...library])
      : null;
  const ok = placeId !== "" && year !== null && !yearProblem && !placeProblem;
  const end = planEnd(scenario);
  const allowed = `Allowed: ${scenario.start_year + 1}${end === undefined ? " onward" : ` – ${end}`}.`;
  const before = year !== null && !yearProblem ? placeIdAt(scenario, year - 1) : "";
  const asks = !yearProblem && asksHome(scenario, placeId, year);
  const sold =
    asks && sell ? { ...scenario.home!, sold_year: year!, sale_proceeds_to: into } : undefined;
  return (
    <Drawer title="Add a move" onClose={onCancel}>
      <Field label="Where to?" help="timeline.location">
        <PlacePicker
          ariaLabel="New move place"
          value={placeId}
          places={places}
          library={library}
          onPick={setPlaceId}
        />
        {placeProblem && (
          <span className="field-error" role="status">
            {placeProblem}
          </span>
        )}
      </Field>
      <YearField
        label="From which year?"
        ariaLabel="New move start year"
        help="timeline.start_year"
        value={year}
        hint={
          year !== null && !yearProblem
            ? sentences(
                agesIn(scenario, year),
                before ? `You live in ${name(before)} until then.` : "",
              )
            : allowed
        }
        onCommit={(y) => {
          setYear(y);
          return y === null ? null : newMoveYearProblem(scenario, y);
        }}
      />
      {quickPicks(scenario).length > 0 && (
        <div className="quick-picks" role="group" aria-label="Quick picks">
          {quickPicks(scenario).map(([label, y]) => (
            <button
              key={label}
              type="button"
              className="secondary chip-button"
              onClick={() => setYear(y)}
            >
              {label}, {y}
            </button>
          ))}
        </div>
      )}
      {asks && (
        <HomeQuestion
          scenario={scenario}
          home={scenario.home!}
          year={year!}
          name={name}
          sell={sell}
          into={into}
          onSell={setSell}
          onInto={setInto}
        />
      )}
      {placeId && scenario.home?.location_id !== placeId && <HousingLine profile={byId(placeId)} />}
      <p className="muted help">Nothing changes until you add the move.</p>
      <div className="drawer-foot sheet-foot">
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          disabled={!ok}
          onClick={() => ok && onAdd({ location_id: placeId, start_year: year! }, sold)}
        >
          Add move
        </button>
      </div>
    </Drawer>
  );
}

/** One white bar of the years at each place, with the first person's age at each start
 * (desktop only; the rows below carry the same facts, so it is hidden from screen readers). */
function YearStrip({ scenario, name }: { scenario: Scenario; name: (id: string) => string }) {
  const parts: { id: string; start: number }[] = [];
  const first = placeIdAt(scenario, scenario.start_year);
  if (first) parts.push({ id: first, start: scenario.start_year });
  for (const e of sortedEntries(scenario))
    if (e.seg.start_year > scenario.start_year && parts.at(-1)?.id !== e.seg.location_id)
      parts.push({ id: e.seg.location_id, start: e.seg.start_year });
  if (!parts.length) return null;
  const last = planEnd(scenario) ?? parts[parts.length - 1].start + 10;
  const birth = /^\d{4}/.test(scenario.taxpayer.birth_date ?? "")
    ? Number(scenario.taxpayer.birth_date.slice(0, 4))
    : null;
  return (
    <div className="year-strip" aria-hidden="true" data-testid="year-strip">
      {parts.map((p, i) => {
        const to = parts[i + 1]?.start ?? last + 1;
        return (
          <div
            key={`${p.id}-${p.start}`}
            className="year-strip-part"
            style={{ flexGrow: Math.max(1, to - p.start) }}
          >
            <span className="year-strip-year">{p.start}</span>
            <span className="year-strip-place">{name(p.id)}</span>
            {birth !== null && (
              <span className="year-strip-age muted small">
                {scenario.taxpayer.name || "Age"} {p.start - birth}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
