import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { changeClaudeDesktop, fetchClaudeDesktop } from "./api";
import HelpTip from "./HelpTip";

export const CONNECTED_NOTE =
  "Connected. Close Claude Desktop completely (right-click its tray icon, Quit) and open it again. Then ask: Add a Roth IRA with $40,000 to my plan.";
export const NOT_INSTALLED_NOTE =
  "Claude Desktop does not seem to be installed; you can connect now and install it later.";

/** Footer card: connect Claude Desktop to the planner in one click. Desktop app only; nothing is
 * shown on Docker or Olares (the endpoint reports `supported: false` there). */
export default function ClaudeConnect() {
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: ["claude-desktop"],
    queryFn: fetchClaudeDesktop,
    retry: false,
  });
  const change = useMutation({
    mutationFn: changeClaudeDesktop,
    onSuccess: (next) => client.setQueryData(["claude-desktop"], next),
  });
  if (!data?.supported) return null;
  return (
    <section className="claude-connect" aria-label="Claude Desktop">
      <strong>Connect Claude</strong> <HelpTip id="claude.connect" label="Connect Claude" />{" "}
      {data.connected ? (
        <button
          type="button"
          className="secondary"
          disabled={change.isPending}
          onClick={() => change.mutate("DELETE")}
        >
          Disconnect
        </button>
      ) : (
        <button type="button" disabled={change.isPending} onClick={() => change.mutate("POST")}>
          Connect to Claude Desktop
        </button>
      )}
      {data.connected && <p role="status">{CONNECTED_NOTE}</p>}
      {!data.claude_found && <p>{NOT_INSTALLED_NOTE}</p>}
      {change.error && (
        <p role="alert" className="error">
          {change.error.message}
        </p>
      )}
    </section>
  );
}
