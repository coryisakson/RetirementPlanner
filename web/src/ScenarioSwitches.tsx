import type { Scenario } from "./api";
import { Check, Field } from "./FormFields";
import { nameOf } from "./LocationPanel";

/** The plan-level switches in one card: they change how the whole plan is projected, not one
 * account or person. The state of the fields (saved values, the either-or between the two
 * Social Security switches) is the same as when they sat on the Income tab. */
export default function ScenarioSwitches({
  scenario,
  set,
  socialSecurityOnly = false,
}: {
  scenario: Scenario;
  set: (patch: Partial<Scenario>) => void;
  /** Only the two Social Security switches, titled "Social Security" (the guided wizard). */
  socialSecurityOnly?: boolean;
}) {
  const profiles = scenario.locations ?? [];
  // Only brokerage (taxable) and cash accounts can receive reinvested money.
  const sinks = scenario.accounts.filter((a) => ["taxable", "cash"].includes(a.account.kind));
  return (
    <fieldset className="switches">
      <legend>{socialSecurityOnly ? "Social Security" : "Scenario switches"}</legend>
      <Check
        label="Never claim Social Security (model retirement without it)"
        help="never_claim_social_security"
        checked={scenario.never_claim_social_security ?? false}
        disabled={scenario.ss_claim_early_reinvest ?? false}
        onChange={(on) => set({ never_claim_social_security: on })}
      />
      <p className="muted help">Nobody is paid Social Security; your saved claim ages are kept.</p>
      <Check
        label="Claim as early as possible (Age 62) and invest 100% into brokerage/investment account"
        help="ss_claim_early_reinvest"
        checked={scenario.ss_claim_early_reinvest ?? false}
        disabled={scenario.never_claim_social_security ?? false}
        onChange={(on) => set({ ss_claim_early_reinvest: on })}
      />
      <p className="muted help">Everyone claims at 62 and the benefit, after tax, is invested.</p>
      {scenario.ss_claim_early_reinvest && (
        <Field label="Reinvestment account: stocks (%), rest bonds" help="ss_reinvest_asset_mix">
          <input
            type="number"
            min={0}
            max={100}
            step={5}
            placeholder="same as brokerage"
            value={
              scenario.ss_reinvest_asset_mix
                ? Math.round(Number(scenario.ss_reinvest_asset_mix.stocks ?? 0) * 100)
                : ""
            }
            onChange={(e) => {
              if (e.target.value === "") return set({ ss_reinvest_asset_mix: null });
              const s = Math.min(100, Math.max(0, Math.round(Number(e.target.value))));
              set({
                ss_reinvest_asset_mix: {
                  stocks: (s / 100).toFixed(2),
                  bonds: ((100 - s) / 100).toFixed(2),
                },
              });
            }}
          />
        </Field>
      )}
      {!socialSecurityOnly && (
        <>
          <Check
            label="Reinvest surplus (years when nobody works)"
            help="reinvest_surplus"
            checked={scenario.reinvest_surplus ?? false}
            onChange={(on) =>
              set({
                reinvest_surplus: on,
                reinvest_surplus_to: on
                  ? (scenario.reinvest_surplus_to ?? sinks[0]?.account.id ?? null)
                  : null,
              })
            }
          />
          <p className="muted help">
            Off: cash left over after spending and tax is spent (shown as extra spending). On: it is
            deposited in the account below. While someone works, only yearly contributions on an
            account are invested.
          </p>
          {scenario.reinvest_surplus && (
            <Field label="Reinvest surplus in" help="reinvest_surplus_to">
              <select
                value={scenario.reinvest_surplus_to ?? ""}
                onChange={(e) => set({ reinvest_surplus_to: e.target.value || null })}
              >
                <option value="">Choose a brokerage or cash account</option>
                {sinks.map((a) => (
                  <option key={a.account.id} value={a.account.id}>
                    {a.account.name || a.account.id}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="State of domicile" help="domicile_state">
            <select
              value={scenario.domicile_state_id ?? ""}
              onChange={(e) => set({ domicile_state_id: e.target.value || null })}
            >
              <option value="">None</option>
              {profiles
                .filter((p) => p.us_resident)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {nameOf(p, p.id)}
                  </option>
                ))}
            </select>
          </Field>
          <p className="muted help">The state that keeps taxing you as a resident, even abroad.</p>
        </>
      )}
    </fieldset>
  );
}
