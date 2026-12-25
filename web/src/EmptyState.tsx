/** First-run hero for the Plans page: what the app does, the two creation paths, and what to
 * gather. Shown only when the user has no plans (PlansPage swaps the actions row for it). */
const NEEDS: { item: string; why: string }[] = [
  {
    item: "Birth dates for both partners",
    why: "drives Social Security, RMDs and life expectancy",
  },
  { item: "Retirement dates", why: "when income switches to withdrawals — easy to change later" },
  { item: "Current balances by account", why: "401(k), IRA, Roth, brokerage, cash, HSA" },
  { item: "Social Security estimates", why: "your PIAs and planned claim ages" },
  { item: "Annual spending in today's dollars", why: "what the plan must cover each year" },
  { item: "Where you live now", why: "local tax and health costs; add planned moves later" },
];

export default function EmptyState({
  onGuided,
  onSample,
  onImport,
}: {
  onGuided: () => void;
  onSample: () => void;
  onImport?: () => void;
}) {
  return (
    <section className="empty-state" aria-label="Get started">
      <h3>Build your first retirement plan</h3>
      <p>
        Answer a few questions about your household, then see year by year how your accounts, taxes,
        Social Security and spending play out — and which choices leave the most after-tax money for
        you and your heirs.
      </p>
      <div className="empty-state-actions">
        <button type="button" onClick={onGuided}>
          Create your first plan (guided)
        </button>
        <button type="button" className="secondary" onClick={onSample}>
          Skip ahead: open a sample plan
        </button>
      </div>
      <details>
        <summary>What you'll need (about 10 minutes to gather)</summary>
        <ul>
          {NEEDS.map((n) => (
            <li key={n.item}>
              <strong>{n.item}</strong> — {n.why}
            </li>
          ))}
        </ul>
        <p className="muted">
          Nothing is required up front: the guided plan starts from sensible defaults you can edit
          at any time. Everything stays on your own server — no bank links, no accounts, no data
          sent anywhere.
        </p>
      </details>
      {onImport && (
        <p className="muted">
          Have a plan file already?{" "}
          <button type="button" className="link" onClick={onImport}>
            Import a plan (JSON)
          </button>
        </p>
      )}
    </section>
  );
}
