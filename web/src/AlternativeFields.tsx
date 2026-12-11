import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { fetchAltPresets, type AccountPlan, type AltPreset, type AltPresets } from "./api";
import { Field, PercentInput } from "./FormFields";

type Account = AccountPlan["account"];

/** The preset's stored defaults for a form (metals have physical and etf costs). */
export function presetPatch(preset: AltPreset, form: string | null): Record<string, unknown> {
  const costs = preset.costs[form ?? ""] ?? preset.costs.any ?? Object.values(preset.costs)[0];
  return {
    tax_class: preset.tax_class,
    real_return: preset.real_return,
    volatility: preset.volatility,
    holding_cost: costs.holding_cost,
    sale_cost: costs.sale_cost,
  };
}

/** Metals have a form; the other presets do not. */
export function presetForms(preset: AltPreset): string[] {
  return Object.keys(preset.costs).filter((k) => k !== "any");
}

const FORM_LABELS: Record<string, string> = {
  physical: "Physical metal",
  etf: "Metals fund (GLD/SLV type)",
};

/** Fields of an alternative holding: preset picker (prefills every default from the API),
 * metal form, editable assumptions, and the tax class line. */
export default function AlternativeFields({
  account: a,
  setAccount,
}: {
  account: Account;
  setAccount: (patch: Record<string, unknown>) => void;
}) {
  const { data } = useQuery<AltPresets>({
    queryKey: ["alt-presets"],
    queryFn: fetchAltPresets,
    staleTime: Infinity,
  });
  const preset = data?.presets[a.preset as string];
  const form = (a.form as string | null | undefined) ?? null;

  // A holding added before the presets arrived has no defaults yet: fill them in once.
  useEffect(() => {
    if (preset && a.real_return === undefined) setAccount(presetPatch(preset, form));
  }, [preset, a.real_return, form, setAccount]);

  const pick = (id: string) => {
    const next = data?.presets[id];
    if (!next) return;
    const forms = presetForms(next);
    const nextForm = forms.length ? (forms.includes(form ?? "") ? form : forms[0]) : null;
    setAccount({ preset: id, form: nextForm, ...presetPatch(next, nextForm) });
  };
  const pickForm = (f: string) => {
    if (!preset) return;
    // Only the form-dependent costs change; the user's other edits stay.
    const costs = preset.costs[f];
    setAccount({ form: f, holding_cost: costs.holding_cost, sale_cost: costs.sale_cost });
  };

  const forms = preset ? presetForms(preset) : [];
  const taxClass = String(a.tax_class ?? preset?.tax_class ?? "collectible");
  const classLabel = data?.tax_classes[taxClass] ?? taxClass;
  const pct = (k: string) => (a[k] as string | undefined) ?? "0";
  return (
    <>
      <Field label="Type of holding" help="alt.preset">
        <select value={String(a.preset ?? "")} onChange={(e) => pick(e.target.value)}>
          {data ? (
            Object.entries(data.presets).map(([id, p]) => (
              <option key={id} value={id}>
                {p.label}
              </option>
            ))
          ) : (
            <option value={String(a.preset ?? "")}>{String(a.preset ?? "")}</option>
          )}
        </select>
      </Field>
      {forms.length > 0 && (
        <Field label="Form" help="alt.form">
          <select value={form ?? forms[0]} onChange={(e) => pickForm(e.target.value)}>
            {forms.map((f) => (
              <option key={f} value={f}>
                {FORM_LABELS[f] ?? f}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Tax class" help="alt.tax_class">
        <select value={taxClass} onChange={(e) => setAccount({ tax_class: e.target.value })}>
          <option value="collectible">Collectible (28% cap)</option>
          <option value="property">Property (normal capital-gains rates)</option>
        </select>
      </Field>
      <p className="muted help" data-testid="taxed-as">
        Taxed as: {classLabel}
      </p>
      <PercentInput
        label="Real return above inflation"
        help="alt.real_return"
        value={pct("real_return")}
        onChange={(v) => setAccount({ real_return: v })}
      />
      <PercentInput
        label="Holding cost per year"
        help="alt.holding_cost"
        min={0}
        value={pct("holding_cost")}
        onChange={(v) => setAccount({ holding_cost: v })}
      />
      <PercentInput
        label="Cost to sell"
        help="alt.sale_cost"
        min={0}
        value={pct("sale_cost")}
        onChange={(v) => setAccount({ sale_cost: v })}
      />
      <PercentInput
        label="Volatility (Monte Carlo only)"
        help="alt.volatility"
        min={0}
        value={pct("volatility")}
        onChange={(v) => setAccount({ volatility: v })}
      />
      <p className="warn" role="note">
        The value is your own estimate, and every default here is an assumption, not a forecast.
        {preset?.note ? ` ${preset.note}` : ""} It sells last, after your other accounts, and only
        at a cost.
      </p>
    </>
  );
}
