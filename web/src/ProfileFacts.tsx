import type { LocationProfile, SourcedValue } from "./api";
import { Check, Field } from "./FormFields";
import NumberInput from "./NumberInput";

interface CareComponent {
  label: string;
  rate: SourcedValue<string>;
  childless_rate?: SourcedValue<string> | null;
  childless_from_age?: SourcedValue<number> | null;
}

function pct(v: string | null | undefined): string {
  return v === null || v === undefined ? "?" : `${(Number(v) * 100).toFixed(2).replace(/0$/, "")}%`;
}

/** The health component with a childless rate (German care insurance), if any. */
export function childlessComponent(p: LocationProfile): CareComponent | undefined {
  const comps = (p.health?.components ?? []) as CareComponent[];
  return comps.find((c) => c.childless_rate);
}

/** The Hebesatz leaf when the profile models the home property tax as Messbetrag x Hebesatz. */
export function homeMultiplier(p: LocationProfile): SourcedValue<string> | undefined {
  const at = (p.asset_taxes ?? {}) as Record<string, unknown>;
  return (at.home_multiplier as SourcedValue<string> | null | undefined) ?? undefined;
}

/** Household facts a profile needs beyond its rule values: the childless flag for care
 * insurance and the Grundsteuermessbetrag of a home there. Both are saved with the profile. */
export function ProfileFacts({
  profile,
  onChange,
  part,
}: {
  profile: LocationProfile;
  onChange: (p: LocationProfile) => void;
  /** Only the care-insurance flag, or only the property-tax base (default: both). */
  part?: "care" | "base";
}) {
  const care = part === "base" ? undefined : childlessComponent(profile);
  const hebesatz = part === "care" ? undefined : homeMultiplier(profile);
  if (!care && !hebesatz) return null;
  const at = (profile.asset_taxes ?? {}) as Record<string, unknown>;
  const base = (at.home_base_amount as string | null | undefined) ?? "";
  const name = profile.name || profile.id;
  return (
    <div className="profile-facts">
      {care && (
        <Check
          label={`Childless household (${care.label}: ${pct(care.childless_rate?.value)} instead of ${pct(care.rate.value)} from age ${care.childless_from_age?.value ?? "?"})`}
          help="location.childless"
          helpLabel="Childless household"
          ariaLabel={`${name}: childless household`}
          checked={Boolean(profile.health?.childless)}
          onChange={(on) =>
            onChange({
              ...profile,
              health: { ...(profile.health ?? { kind: "none" }), childless: on },
            })
          }
        />
      )}
      {hebesatz && (
        <Field label="Grundsteuermessbetrag (EUR a year)" help="location.grundsteuer">
          <NumberInput
            nullable
            min={0}
            step={0.01}
            aria-label={`${name}: Grundsteuermessbetrag`}
            value={base}
            onValue={(n, text) =>
              onChange({
                ...profile,
                asset_taxes: {
                  ...at,
                  home_base_amount: n === null ? null : text,
                },
              })
            }
          />
          <span className="help">
            Property tax = Messbetrag x Hebesatz{" "}
            {hebesatz.value === null ? "(not set)" : `${Math.round(Number(hebesatz.value) * 100)}%`}
            .{" "}
            {base === "" && (
              <strong className="warn">
                Blank: the property tax for a home here is unknown and flagged in each year, not
                counted as zero.
              </strong>
            )}
          </span>
        </Field>
      )}
    </div>
  );
}
