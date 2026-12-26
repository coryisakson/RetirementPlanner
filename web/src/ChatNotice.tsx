import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { fetchChatAutosave, fetchClaudeDesktop, saveChatAutosave, undoPlan } from "./api";
import { setChatNotice, useChatNotice, type DeltaKey, type DeltaValue } from "./chatNoticeStore";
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
        {notice.saved_version === undefined ? (
          <button
            type="button"
            onClick={() => undo.mutate(notice.plan_id)}
            disabled={undo.isPending}
          >
            Undo
          </button>
        ) : (
          <span className="muted">
            Saved as version {notice.saved_version}; open the earlier version in the history to go
            back.
          </span>
        )}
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

export const CHAT_AUTOSAVE_NOTE =
  "Only matters when an AI assistant edits your plan through chat; it has no effect otherwise.";

/** Footer switch: also save a version after each applied chat edit (off by default). Hidden when
 * the Claude Desktop status says Claude is not connected; where the status cannot say (Docker,
 * Olares, or an unreadable status) it stays visible with a one-line explanation. */
export function ChatAutosaveToggle() {
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: ["chat-autosave"],
    queryFn: fetchChatAutosave,
    retry: false,
  });
  const claude = useQuery({
    queryKey: ["claude-desktop"],
    queryFn: fetchClaudeDesktop,
    retry: false,
  });
  const save = useMutation({
    mutationFn: saveChatAutosave,
    onSuccess: (next) => client.setQueryData(["chat-autosave"], next),
  });
  if (!data) return null;
  const known = claude.data?.supported === true;
  // Never hide a switch that is on: the user must be able to turn it off.
  if (known && !claude.data?.connected && !data.enabled) return null;
  return (
    <span className="update-toggle">
      <label>
        <input
          type="checkbox"
          checked={data.enabled}
          disabled={save.isPending}
          aria-describedby={known ? undefined : "chat-autosave-note"}
          onChange={(e) => save.mutate(e.target.checked)}
        />{" "}
        Save a version after each chat edit
      </label>
      {!known && (
        <span id="chat-autosave-note" className="muted">
          {" "}
          ({CHAT_AUTOSAVE_NOTE})
        </span>
      )}
    </span>
  );
}
