import type { QueryClient } from "@tanstack/react-query";
import type { PlanDetail } from "./api";
import { setChatNotice, type DraftChanged } from "./chatNoticeStore";

/** `ui.navigate`: the chat asked the open browser to show a tab. */
export interface NavigateEvent {
  plan_id?: number;
  group: "in" | "out";
  tab: string;
}

/** The hash a navigate event opens: `#/plans/3?in=accounts`. */
export function navigateHash(e: NavigateEvent, currentHash: string): string {
  const m = /^#\/plans\/(\d+)/.exec(currentHash);
  const id = e.plan_id ?? (m ? Number(m[1]) : null);
  return id === null ? currentHash : `#/plans/${id}?${e.group}=${encodeURIComponent(e.tab)}`;
}

/** Apply one `draft.changed` event: refetch the plan unless this browser already has that
 * revision (its own autosave), and tell the user when the chat made the change. */
export function onDraftChanged(client: QueryClient, e: DraftChanged): void {
  const cached = client.getQueryData<PlanDetail>(["plan", e.plan_id]);
  if (cached === undefined || (cached.draft_rev ?? 0) < e.rev) {
    void client.invalidateQueries({ queryKey: ["plan", e.plan_id] });
    void client.invalidateQueries({ queryKey: ["plans"] });
  }
  if (e.source === "chat") setChatNotice(e);
}

/** Open `/api/events` and keep the query cache in step with what the server says changed. The
 * browser reconnects by itself; after a gap everything is refetched, since events were missed.
 * Returns a function that closes the stream. */
export function startEventStream(client: QueryClient): () => void {
  if (typeof EventSource === "undefined") return () => undefined;
  const source = new EventSource("/api/events");
  let opened = false;
  const refetchAll = () => void client.invalidateQueries({ queryKey: ["plan"] });
  source.addEventListener("open", () => {
    if (opened) refetchAll();
    opened = true;
  });
  source.addEventListener("resync", refetchAll);
  source.addEventListener("draft.changed", (m) => {
    onDraftChanged(client, JSON.parse((m as MessageEvent<string>).data) as DraftChanged);
  });
  source.addEventListener("ui.navigate", (m) => {
    const hash = navigateHash(
      JSON.parse((m as MessageEvent<string>).data) as NavigateEvent,
      window.location.hash,
    );
    if (hash !== window.location.hash) window.location.hash = hash;
  });
  return () => source.close();
}
