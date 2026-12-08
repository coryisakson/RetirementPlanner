import type { ReactNode } from "react";
import {
  DEFAULT_ESTATE,
  RELATIONSHIPS,
  type BeneficiaryShare,
  type EstatePlan,
  type Heir,
  type Scenario,
} from "./api";
import { fromPercent, money, toPercent } from "./format";
import RepeatingList from "./RepeatingList";

const REL_LABELS: Record<string, string> = {
  child: "Child",
  grandchild: "Grandchild",
  parent: "Parent",
  sibling: "Sibling",
  niece_nephew: "Niece / nephew",
  other: "Other",
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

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

/** Step 11: heirs, death-related settings and the beneficiary of each account. */
export default function EstateFields({
  scenario,
  onChange,
}: {
  scenario: Scenario;
  onChange: (patch: Partial<Scenario>) => void;
}) {
  const estate: EstatePlan = { ...DEFAULT_ESTATE, ...(scenario.estate ?? {}) };
  const setEstate = (patch: Partial<EstatePlan>) => onChange({ estate: { ...estate, ...patch } });
  const heirs = estate.heirs;
  const newHeir = (): Heir => {
    let n = heirs.length + 1;
    while (heirs.some((h) => h.id === `heir-${n}`)) n += 1;
    return {
      id: `heir-${n}`,
      name: `Heir ${n}`,
      relationship: "child",
      birth_date: "2000-01-01",
      income: "60000",
      filing_status: "single",
    };
  };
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
      <p className="muted">
        Enter a death year on a person to model survivor years. With none, the estate passes to the
        heirs at the end of the projection. Heir income and filing status set the tax on what they
        draw from inherited IRAs and plans.
      </p>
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
          { header: "Birth date", cell: (h) => h.birth_date },
          { header: "Other income ($/yr)", cell: (h) => money(Number(h.income)), numeric: true },
        ]}
        warn={(h) =>
          !h.birth_date
            ? "Enter a birth date"
            : !Number.isFinite(Number(h.income)) || Number(h.income) < 0
              ? "The income is not a dollar amount of $0 or more"
              : null
        }
        empty="No heirs yet. Add the people who inherit; their income and filing status set the tax on inherited IRAs and plans."
        newItem={newHeir}
        duplicate={(h) => ({ ...structuredClone(h), id: newHeir().id, name: `${h.name} copy` })}
        renderEditor={(h, update, _i, remove) => (
          <div className="row" aria-label={`Heir ${h.name || h.id}`}>
            <Field label="Heir name">
              <input value={h.name} onChange={(e) => update({ ...h, name: e.target.value })} />
            </Field>
            <Field label="Relationship">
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
            <Field label="Birth date">
              <input
                type="date"
                value={h.birth_date}
                onChange={(e) => update({ ...h, birth_date: e.target.value })}
              />
            </Field>
            <Field label="Other income (today's $)">
              <input
                type="number"
                min={0}
                value={h.income}
                onChange={(e) => update({ ...h, income: e.target.value || "0" })}
              />
            </Field>
            <Field label="Filing status">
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
            <label className="check">
              <input
                type="checkbox"
                checked={h.disabled_or_chronically_ill ?? false}
                onChange={(e) => update({ ...h, disabled_or_chronically_ill: e.target.checked })}
              />
              Disabled or chronically ill
            </label>
            <button type="button" onClick={remove}>
              Remove heir
            </button>
          </div>
        )}
      />

      <Field label="Heirs draw inherited pre-tax money">
        <select
          value={estate.heir_policy}
          onChange={(e) => setEstate({ heir_policy: e.target.value as EstatePlan["heir_policy"] })}
        >
          <option value="tax_minimizing">Tax-minimizing (engine picks the schedule)</option>
          <option value="even">Evenly over the 10 years</option>
          <option value="back_loaded">Back-loaded (only RMDs, rest in year 10)</option>
        </select>
      </Field>
      {scenario.spouse && (
        <>
          <Field label="Surviving spouse keeps inherited IRAs/plans">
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
          <label className="check">
            <input
              type="checkbox"
              checked={estate.survivor_dependent_child ?? false}
              onChange={(e) => setEstate({ survivor_dependent_child: e.target.checked })}
            />
            Survivor keeps a home for a dependent child (qualifying surviving spouse)
          </label>
          <Field label="Survivor spending (% of the couple's)">
            <input
              type="number"
              min={1}
              max={200}
              value={toPercent(estate.survivor_spending_share ?? "1")}
              onChange={(e) => setEstate({ survivor_spending_share: fromPercent(e.target.value) })}
            />
          </Field>
          <Field label="Pension continued to the survivor (%)">
            <input
              type="number"
              min={0}
              max={100}
              value={toPercent(estate.pension_survivor_share ?? "0")}
              onChange={(e) => setEstate({ pension_survivor_share: fromPercent(e.target.value) })}
            />
          </Field>
          <label className="check">
            <input
              type="checkbox"
              checked={estate.portability ?? true}
              onChange={(e) => setEstate({ portability: e.target.checked })}
            />
            Elect portability of the first spouse's unused estate exclusion
          </label>
        </>
      )}

      <h4>Beneficiary of each account</h4>
      {scenario.accounts.map((a) => (
        <Field key={a.account.id} label={`${a.account.name || a.account.id}`}>
          <select
            aria-label={`Beneficiary of ${a.account.name || a.account.id}`}
            value={choiceOf(estate, a.account.id)}
            onChange={(e) => designate(a.account.id, e.target.value)}
          >
            <option value="default">
              {scenario.spouse ? "Spouse, then the heirs equally" : "The heirs equally"}
            </option>
            {scenario.spouse && <option value="spouse">Spouse only</option>}
            {heirs.length > 1 && <option value="heirs">The heirs equally (skip the spouse)</option>}
            {heirs.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name || h.id}
              </option>
            ))}
          </select>
        </Field>
      ))}
    </fieldset>
  );
}
