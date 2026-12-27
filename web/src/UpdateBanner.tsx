import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  applyUpdate,
  fetchUpdateCheck,
  fetchUpdateSettings,
  fetchUpdateStatus,
  saveUpdateSettings,
  type UpdateAvailable,
} from "./api";
import Drawer from "./Drawer";
import {
  REMIND_KEY,
  REMIND_MS,
  SKIP_KEY,
  dockerUpdateCommand,
  isAvailable,
  readPrefs,
  safeHttpsUrl,
  shouldShowBanner,
} from "./updateLogic";

const STOPPED = ["error", "launching"];

/** Desktop only: confirm, start the update, then poll its progress until the app closes. */
function UpdateNow({ update, pollMs }: { update: UpdateAvailable; pollMs: number }) {
  const [phase, setPhase] = useState<"idle" | "confirm" | "running">("idle");
  const start = useMutation({
    mutationFn: applyUpdate,
    onMutate: () => setPhase("running"),
    onError: () => setPhase("idle"),
  });
  const status = useQuery({
    queryKey: ["update-status"],
    queryFn: fetchUpdateStatus,
    enabled: phase === "running" && start.isSuccess,
    refetchInterval: (q) => (STOPPED.includes(q.state.data?.stage ?? "") ? false : pollMs),
    retry: false,
  });
  const st = status.data;
  const failed = st?.stage === "error" ? (st.error ?? "The update failed.") : null;
  const message = start.error ? start.error.message : failed;
  const busy = phase === "running" && !failed;
  const pct =
    st?.bytes_total && st.bytes_total > 0
      ? Math.round(((st.bytes_done ?? 0) / st.bytes_total) * 100)
      : null;
  if (busy) {
    const text =
      st?.stage === "launching"
        ? "Closing to install the update. The app reopens by itself."
        : st?.stage === "verifying" || st?.stage === "backing_up"
          ? "Checking the download and backing up your plans…"
          : `Downloading the update…${pct === null ? "" : ` ${pct}%`}`;
    return <p role="status">{text}</p>;
  }
  return (
    <div>
      {message && <p role="alert">{message}</p>}
      {phase === "confirm" ? (
        <div role="alertdialog" aria-label={`Update to ${update.latest}?`}>
          <p>
            The app will close and reopen to install version {update.latest}. Your plans are backed
            up first.
          </p>
          <button type="button" onClick={() => start.mutate()}>
            Update and restart
          </button>{" "}
          <button type="button" className="secondary" onClick={() => setPhase("idle")}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => setPhase("confirm")}>
          Update now
        </button>
      )}
    </div>
  );
}

/** A small header chip "Version X is available"; the release notes open in the side drawer. */
export default function UpdateBanner({ pollMs = 1000 }: { pollMs?: number }) {
  const { data } = useQuery({
    queryKey: ["update-check"],
    queryFn: fetchUpdateCheck,
    staleTime: 3600 * 1000,
    retry: false,
  });
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState(readPrefs);
  const [openedAt] = useState(() => Date.now());
  if (!isAvailable(data) || !shouldShowBanner(data, prefs, openedAt)) return null;

  const title = `Version ${data.latest} is available`;
  const page = safeHttpsUrl(data.release_url);
  const remind = () => {
    window.localStorage.setItem(REMIND_KEY, String(Date.now() + REMIND_MS));
    setPrefs(readPrefs());
    setOpen(false);
  };
  const skip = () => {
    window.localStorage.setItem(SKIP_KEY, data.latest ?? "");
    setPrefs(readPrefs());
    setOpen(false);
  };
  return (
    <>
      <button type="button" className="update-chip" onClick={() => setOpen(true)}>
        {title}
      </button>
      {open && (
        <Drawer title={title} onClose={() => setOpen(false)}>
          <p>
            You have {data.current}.
            {data.published_at ? ` Released ${data.published_at.slice(0, 10)}.` : ""}
          </p>
          {data.notes_markdown ? (
            <pre className="update-notes">{data.notes_markdown}</pre>
          ) : (
            <p>No release notes.</p>
          )}
          {page && (
            <p>
              <a href={page} target="_blank" rel="noopener noreferrer">
                Release page
              </a>
            </p>
          )}
          {data.environment === "docker" && (
            <div>
              <p>
                To update, run this on the computer that runs the app (it backs up your data first):
              </p>
              <pre className="update-command">
                <code>{dockerUpdateCommand(window.navigator.userAgent, data.image_tag)}</code>
              </pre>
              <p className="muted small">
                Or, in the RetirementPlanner folder in your home folder, double-click update.cmd
                (Windows) or update.command (Mac).
              </p>
            </div>
          )}
          {data.environment === "desktop" && data.asset_url && (
            <UpdateNow update={data} pollMs={pollMs} />
          )}
          <div className="update-actions">
            <button type="button" className="secondary" onClick={remind}>
              Remind me later
            </button>
            <button type="button" className="secondary" onClick={skip}>
              Skip this version
            </button>
          </div>
        </Drawer>
      )}
    </>
  );
}

/** Footer switch for the update check (stored in the database). */
export function UpdateSettingsToggle() {
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: ["update-settings"],
    queryFn: fetchUpdateSettings,
    retry: false,
  });
  const save = useMutation({
    mutationFn: saveUpdateSettings,
    onSuccess: (next) => {
      client.setQueryData(["update-settings"], next);
      void client.invalidateQueries({ queryKey: ["update-check"] });
    },
  });
  if (!data) return null;
  return (
    <span className="update-toggle">
      <label>
        <input
          type="checkbox"
          checked={data.enabled}
          disabled={data.locked_by_env || save.isPending}
          onChange={(e) => save.mutate(e.target.checked)}
        />{" "}
        Check for updates
      </label>
      {data.locked_by_env && <span> (switched off by RP_UPDATE_CHECK=0)</span>}
    </span>
  );
}
