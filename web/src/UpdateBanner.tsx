import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { fetchUpdateCheck, fetchUpdateSettings, saveUpdateSettings } from "./api";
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

/** A small header chip "Version X is available"; the release notes open in the side drawer. */
export default function UpdateBanner() {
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
            </div>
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
