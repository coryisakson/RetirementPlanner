import { useMemo } from "react";
import type { ProjectionResult } from "./api";
import { KIND_LABELS } from "./BalanceChart";
import { money, percent } from "./format";

export interface AccountMeta {
  name: string;
  kind: string;
}

const UNKNOWN_KIND = "__unknown__";

/** Withdrawals summed over the whole horizon, per account and per account type. Shown on the
 * Withdrawals page only. */
export default function WithdrawalSummary({
  result,
  accounts,
  real = false,
}: {
  result: ProjectionResult;
  accounts: Map<string, AccountMeta>;
  real?: boolean;
}) {
  const { byAccount, byKind, total } = useMemo(() => {
    const acct = new Map<string, number>();
    const kind = new Map<string, number>();
    let sum = 0;
    for (const row of result.rows) {
      const scale = real ? Number(row.deflator) : 1;
      for (const w of row.withdrawals) {
        const amt = Number(w.amount) / scale;
        sum += amt;
        acct.set(w.account_id, (acct.get(w.account_id) ?? 0) + amt);
        const k = accounts.get(w.account_id)?.kind ?? UNKNOWN_KIND;
        kind.set(k, (kind.get(k) ?? 0) + amt);
      }
    }
    const desc = (a: [string, number], b: [string, number]) => b[1] - a[1];
    return {
      byAccount: [...acct.entries()].sort(desc),
      byKind: [...kind.entries()].sort(desc),
      total: sum,
    };
  }, [result, accounts, real]);

  const share = (v: number) => (total > 0 ? percent(v / total, 0) : "–");
  const kindLabel = (k: string) => (k === UNKNOWN_KIND ? "Unknown" : (KIND_LABELS[k] ?? k));

  return (
    // Open: on the Withdrawals page these totals are the main content.
    <details className="withdrawal-summary" open>
      <summary>Withdrawals by account (whole horizon)</summary>
      {byAccount.length === 0 ? (
        <p className="muted">No withdrawals in this projection.</p>
      ) : (
        <>
          <div className="table-wrap">
            <table className="mini" aria-label="Withdrawals by account">
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col">Type</th>
                  <th scope="col">Total withdrawn</th>
                  <th scope="col">Share</th>
                </tr>
              </thead>
              <tbody>
                {byAccount.map(([id, v]) => {
                  const meta = accounts.get(id);
                  return (
                    <tr key={id}>
                      <td>{meta?.name || id}</td>
                      <td>{meta ? kindLabel(meta.kind) : "Unknown"}</td>
                      <td>{money(v)}</td>
                      <td>{share(v)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="table-wrap">
            <table className="mini" aria-label="Withdrawals by account type">
              <thead>
                <tr>
                  <th scope="col">Account type</th>
                  <th scope="col">Total withdrawn</th>
                  <th scope="col">Share</th>
                </tr>
              </thead>
              <tbody>
                {byKind.map(([k, v]) => (
                  <tr key={k}>
                    <td>{kindLabel(k)}</td>
                    <td>{money(v)}</td>
                    <td>{share(v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="muted">
        Sum of every year's withdrawals ({real ? "real" : "nominal"} dollars). The per-year
        breakdown is in each year's expanded detail.
      </p>
    </details>
  );
}
