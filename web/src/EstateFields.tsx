import {
  DEFAULT_ESTATE,
  RELATIONSHIPS,
  type BeneficiaryShare,
  type EstatePlan,
  type Heir,
  type Scenario,
} from "./api";
import Explainer from "./Explainer";
import { Check, Field, MoneyInput, PercentBox } from "./FormFields";
import Advanced from "./Advanced";
import { ageInYearText, isAmount, money } from "./format";
import { personNames } from "./labels";
import NumberInput from "./NumberInput";
import RepeatingList from "./RepeatingList";

const REL_LABELS: Record<string, string> = {
  child: "Child",
  grandchild: "Grandchild",
  parent: "Parent",
  sibling: "Sibling",
  niece_nephew: "Niece / nephew",
  other: "Other",
};

/** Equal shares as decimal strings that sum to exactly 1 (the last takes the remainder). */
export function equalShares(ids: string[]): BeneficiaryShare[] {
  const n = ids.length;
  const unit = Math.floor(1_000_000 / n);
  return ids.map((id, i) => ({
    beneficiary: id,
    share: String((i === n - 1 ? 1_000_000 - unit * (n - 1) : unit) / 1_000_000),
  }));
}

function choiceOf(estate: EstatePlan, accountId: string): string {
  const d = estate.designations.find((x) => x.account_id === accountId);
  if (!d || d.primary.length === 0) return "default";
  if (d.primary.length === 1) return d.primary[0].beneficiary;
  return "heirs";
}

/** An heir's age in a year (the "Age today" box passes the current year, the Age column the
 * plan's first) from a stored birth date ("" when none). */
function heirAge(birth: string, startYear: number): string {
  const y = /^\d{4}-\d{2}-\d{2}$/.test(birth) ? Number(birth.slice(0, 4)) : NaN;
  return Number.isFinite(y) ? String(startYear - y) : "";
}

/** The birth date stored for an age typed in: January 1 of the derived year ("" when blank). */
function birthDateForAge(n: number | null, startYear: number): string {
  if (n === null || !Number.isInteger(n) || n < 0 || n > 120) return "";
  return `${String(startYear - n).padStart(4, "0")}-01-01`;
}

function heirAgeText(birth: string, startYear: number): string {
  const a = heirAge(birth, startYear);
  return a === "" ? "" : `${a} in ${startYear}`;
}

/** Step 11: heirs, death-related settings and the beneficiary of each account. */
export default function EstateFields({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (patch: Partial<Scenario>) => void;
}) {
  const thisYear = new Date().getFullYear();
  const estate: EstatePlan = { ...DEFAULT_ESTATE, ...(scenario.estate ?? {}) };
  const setEstate = (patch: Partial<EstatePlan>) => onChange({ estate: { ...estate, ...patch } });
  const heirs = estate.heirs;
  const spouse = personNames(scenario).spouse;
  const freshId = () => {
    let n = heirs.length + 1;
    while (heirs.some((h) => h.id === `heir-${n}`)) n += 1;
    return `heir-${n}`;
  };
  // A new heir is a draft with the name, birth date and income empty (input-screens.md §14).
  const newHeir = (): Heir => ({
    id: freshId(),
    name: "",
    relationship: "child",
    birth_date: "",
    income: "",
    filing_status: "single",
  });
  // A removed heir also loses their beneficiary designations.
  const setHeirs = (next: Heir[]) => {
    const kept = new Set(next.map((h) => h.id));
    setEstate({
      heirs: next,
      designations: estate.designations.filter((d) =>
        d.primary.every(
          (s) => kept.has(s.beneficiary) || !heirs.some((h) => h.id === s.beneficiary),
        ),
      ),
    });
  };
  const designate = (accountId: string, choice: string) => {
    const rest = estate.designations.filter((d) => d.account_id !== accountId);
    if (choice === "default") return setEstate({ designations: rest });
    const primary =
      choice === "heirs"
        ? equalShares(heirs.map((h) => h.id))
        : [{ beneficiary: choice, share: "1" }];
    setEstate({ designations: [...rest, { account_id: accountId, primary }] });
  };

  return (
    <fieldset aria-label="Estate">
      <legend>Estate: heirs and beneficiaries</legend>
      <Explainer id="estate" />
      <RepeatingList<Heir>
        label="Heirs"
        noun="heir"
        addLabel="Add heir"
        items={heirs}
        onChange={setHeirs}
        itemName={(h) => h.name || h.id}
        columns={[
          { header: "Name", cell: (h) => h.name || h.id },
          { header: "Relationship", cell: (h) => REL_LABELS[h.relationship] },
          { header: "Age", cell: (h) => heirAgeText(h.birth_date, scenario.start_year) },
          { header: "Other income ($/yr)", cell: (h) => money(Number(h.income)), numeric: true },
        ]}
        warn={(h) =>
          !h.birth_date
            ? "Enter an age"
            : !Number.isFinite(Number(h.income)) || Number(h.income) < 0
              ? "The income is not a dollar amount of $0 or more"
              : null
        }
        empty="No heirs yet. Add the people who inherit; their income and filing status set the tax on inherited IRAs and plans."
        duplicate={null}
        newItem={newHeir}
        ready={(h) => h.name.trim() !== "" && h.birth_date !== "" && isAmount(h.income)}
        renderEditor={(h, update) => (
          <div className="row" aria-label={`Heir ${h.name || h.id}`}>
            <Field label="Heir name">
              <input value={h.name} onChange={(e) => update({ ...h, name: e.target.value })} />
            </Field>
            <Field label="Relationship" help="heir.relationship">
              <select
                value={h.relationship}
                onChange={(e) =>
                  update({ ...h, relationship: e.target.value as Heir["relationship"] })
                }
              >
                {RELATIONSHIPS.map((r) => (
                  <option key={r} value={r}>
                    {REL_LABELS[r]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Age today" help="heir.age" hint="Your best guess is fine.">
              <NumberInput
                nullable
                inputMode="numeric"
                min={0}
                max={120}
                value={heirAge(h.birth_date, thisYear)}
                onValue={(n) => update({ ...h, birth_date: birthDateForAge(n, thisYear) })}
              />
            </Field>
            <MoneyInput
              label="Other income (today's $)"
              help="heir.income"
              per="yr"
              value={h.income}
              onChange={(v) => update({ ...h, income: v })}
            />
            <Field label="Filing status" help="heir.filing_status">
              <select
                value={h.filing_status}
                onChange={(e) =>
                  update({ ...h, filing_status: e.target.value as Heir["filing_status"] })
                }
              >
                <option value="single">Single</option>
                <option value="mfj">Married filing jointly</option>
                <option value="hoh">Head of household</option>
              </select>
            </Field>
            <Advanced id="heir-more" title="More">
              <Field label="Birth date" hint={ageInYearText(h.birth_date, scenario.start_year)}>
                <input
                  type="date"
                  value={h.birth_date}
                  onChange={(e) => update({ ...h, birth_date: e.target.value })}
                />
              </Field>
              <Check
                label="Disabled or chronically ill"
                help="heir.disabled"
                checked={h.disabled_or_chronically_ill ?? false}
                onChange={(on) => update({ ...h, disabled_or_chronically_ill: on })}
              />
            </Advanced>
          </div>
        )}
      />

      {scenario.spouse && (
        <>
          <h3>If one of you dies first</h3>
          <p className="muted">
            To model it, set an early death year on a person in the Household tab.
          </p>
          <Field
            label="Survivor spending (% of the couple's)"
            help="estate.survivor_spending"
            hint="Many plans use 70–80%."
          >
            <PercentBox
              min={1}
              max={200}
              value={estate.survivor_spending_share ?? "1"}
              onChange={(v) => setEstate({ survivor_spending_share: v })}
            />
          </Field>
          <Field label="Pension continued to the survivor (%)" help="estate.pension_survivor">
            <PercentBox
              min={0}
              value={estate.pension_survivor_share ?? "0"}
              onChange={(v) => setEstate({ pension_survivor_share: v })}
            />
          </Field>
        </>
      )}

      <Advanced id="estate-more" title="More options">
        <Field label="Heirs draw inherited pre-tax money" help="estate.heir_policy">
          <select
            value={estate.heir_policy}
            onChange={(e) =>
              setEstate({ heir_policy: e.target.value as EstatePlan["heir_policy"] })
            }
          >
            <option value="tax_minimizing">Lowest tax (the planner picks the schedule)</option>
            <option value="even">Evenly over the 10 years</option>
            <option value="back_loaded">Back-loaded (minimum withdrawals, rest in year 10)</option>
          </select>
        </Field>
        {scenario.spouse && (
          <>
            <Field
              label="Surviving spouse keeps inherited IRAs/plans"
              help="estate.spouse_election"
            >
              <select
                value={estate.spouse_election}
                onChange={(e) =>
                  setEstate({ spouse_election: e.target.value as EstatePlan["spouse_election"] })
                }
              >
                <option value="treat_as_own">As their own (rollover)</option>
                <option value="inherited_ira">As an inherited IRA (no 10% tax before 59½)</option>
              </select>
            </Field>
            <Check
              label="Survivor keeps a home for a dependent child (qualifying surviving spouse)"
              help="estate.survivor_dependent_child"
              checked={estate.survivor_dependent_child ?? false}
              onChange={(on) => setEstate({ survivor_dependent_child: on })}
            />
            <Check
              label="Elect portability of the first spouse's unused estate exclusion (usually yes)"
              help="estate.portability"
              checked={estate.portability ?? true}
              onChange={(on) => setEstate({ portability: on })}
            />
          </>
        )}
      </Advanced>

      <h3>Who gets each account</h3>
      <p>
        {spouse
          ? `All accounts go to ${spouse} first, then the heirs in equal shares.`
          : "All accounts go to the heirs in equal shares."}{" "}
        You can change it for one account.
      </p>
      <Advanced id="estate-beneficiaries" title="Change for one account">
        {scenario.accounts.map((a) => (
          <Field
            key={a.account.id}
            label={`${a.account.name || a.account.id}`}
            help="estate.beneficiary"
          >
            <select
              aria-label={`Beneficiary of ${a.account.name || a.account.id}`}
              value={choiceOf(estate, a.account.id)}
              onChange={(e) => designate(a.account.id, e.target.value)}
            >
              <option value="default">
                {spouse ? `${spouse}, then the heirs equally` : "The heirs equally"}
              </option>
              {spouse && <option value="spouse">{spouse} only</option>}
              {heirs.length > 1 && (
                <option value="heirs">The heirs equally (skip the spouse)</option>
              )}
              {heirs.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name || h.id}
                </option>
              ))}
            </select>
          </Field>
        ))}
      </Advanced>
    </fieldset>
  );
}
