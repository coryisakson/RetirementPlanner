import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { undoPlan } from "./api";
import { setChatNotice, useChatNotice, type DeltaKey, type DeltaValue } from "./chatNotice";
import { money } from "./format";
import { INPUT_TAB_IDS, inputTabOf } from "./ScenarioForm";

const NOTICE_MS = 20000;

const LABELS: Record<DeltaKey, string> = {
  net_to_heirs: "Net to heirs",
  ending_balance: "Ending balance",
  lifetime_federal_tax: "Lifetime federal tax",
  first_shortfall_year: "First shortfall",
};

function shown(key: DeltaKey, v: DeltaValue): string {
  const f = (x: string | number | null) =>
    x === null ? "none" : key === "first_shortfall_year" ? String(x) : money(Number(x));
  return `${LABELS[key]} ${f(v.before)} → ${f(v.after)}`;
}

/** "From chat: added a Roth IRA, $40,000. Undo", with the headline numbers it moved. */
export default function ChatNotice() {
  const notice = useChatNotice();
  const client = useQueryClient();
  const undo = useMutation({
    mutationFn: (planId: number) => undoPlan(planId),
    onSuccess: (r, planId) => {
      client.setQueryData(["plan", planId], r.plan);
      setChatNotice(null);
    },
  });
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setChatNotice(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);
  if (!notice) return null;

  // The input tab holding the first changed field (spending and assumptions live in the Budget
  // and Market panel, which is not a tab).
  const tab = notice.paths
    .map((p) => inputTabOf(p.replace(/\[[^\]]*\]/g, "")))
    .find((t) => t !== null && INPUT_TAB_IDS.includes(t));
  const show = () => {
    if (tab) window.location.hash = `#/plans/${notice.plan_id}?in=${tab}`;
  };
  const deltas = Object.entries(notice.deltas ?? {}) as [DeltaKey, DeltaValue][];
  return (
    <div className="chat-notice" role="status" aria-live="polite">
      <p>From chat: {notice.summary}</p>
      {deltas.length > 0 && (
        <p className="deltas muted">{deltas.map(([k, v]) => shown(k, v)).join(" · ")}</p>
      )}
      <div className="actions">
        <button type="button" onClick={() => undo.mutate(notice.plan_id)} disabled={undo.isPending}>
          Undo
        </button>
        {tab && (
          <button type="button" className="secondary" onClick={show}>
            Show
          </button>
        )}
        <button type="button" className="secondary" onClick={() => setChatNotice(null)}>
          Dismiss
        </button>
      </div>
      {undo.error && (
        <p role="alert" className="error">
          {undo.error.message}
        </p>
      )}
    </div>
  );
}
