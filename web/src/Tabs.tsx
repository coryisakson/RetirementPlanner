import { useEffect, useState, type ReactNode } from "react";

/** UI view state (tabs, collapsed sections) is remembered in localStorage under this prefix. It
 * is not plan input: plan inputs persist on the server (versions and the draft). */
const PREFIX = "rp.";

function load(key: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    window.localStorage.setItem(PREFIX + key, value);
  } catch {
    // Storage full or disabled: the state still works for this page view.
  }
}

/** A remembered on/off switch (collapsed sections, the inputs area). */
export function useStoredFlag(
  key: string,
  initial: boolean,
  /** An older key still read when `key` has no value, so remembered state survives a rename. */
  legacyKey?: string,
): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(() => {
    const v = load(key) ?? (legacyKey ? load(legacyKey) : null);
    return v === null ? initial : v === "1";
  });
  const set = (v: boolean) => {
    setOn(v);
    store(key, v ? "1" : "0");
  };
  return [on, set];
}

/** Query part of the hash: `#/plans/1?in=accounts&out=montecarlo`. */
function hashParams(): URLSearchParams {
  const h = window.location.hash;
  const q = h.indexOf("?");
  return new URLSearchParams(q < 0 ? "" : h.slice(q + 1));
}

/** The selected tab for `param`, kept in the URL hash (so a reload or a shared link reopens it).
 * With `remember`, the last choice is also kept in localStorage and used when the URL has none.
 * The results tab does not remember: a plan opened from the list (no `?out=` in the URL) must land
 * on the default, and a value left in the browser by an older build used to override it.
 * `aliases` maps retired tab ids to the tab that replaced them: a URL with an old id opens the new
 * tab, the URL is rewritten to the new id, and `onAlias` hears the old id (to open its section). */
export function useTabState(
  param: string,
  ids: readonly string[],
  fallback: string,
  remember = true,
  aliases: Readonly<Record<string, string>> = {},
  onAlias?: (old: string) => void,
): [string, (id: string) => void] {
  // Own keys only: a URL like ?out=toString must not match Object.prototype.
  const alias = (id: string) => (Object.hasOwn(aliases, id) ? aliases[id] : undefined);
  const read = () => {
    const raw = hashParams().get(param) ?? (remember ? load(`tab.${param}`) : null);
    const v = raw !== null ? (alias(raw) ?? raw) : null;
    return v !== null && ids.includes(v) ? v : fallback;
  };
  const [tab, setTab] = useState(read);
  const writeHash = (id: string) => {
    const base = window.location.hash.split("?")[0] || "#/";
    const p = hashParams();
    p.set(param, id);
    // replaceState: no hashchange event and no history entry per tab click.
    window.history.replaceState(null, "", `${base}?${p.toString()}`);
  };
  useEffect(() => {
    const redirect = () => {
      const raw = hashParams().get(param);
      const to = raw === null ? undefined : alias(raw);
      if (raw === null || to === undefined) return;
      writeHash(to);
      onAlias?.(raw);
    };
    redirect();
    const onHash = () => {
      setTab(read());
      redirect();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read() only depends on the URL
  }, []);
  const select = (id: string) => {
    const to = alias(id) ?? id;
    setTab(to);
    if (remember) store(`tab.${param}`, to);
    writeHash(to);
  };
  return [tab, select];
}

export interface TabDef {
  id: string;
  label: string;
  /** Short label for the sidebar; `label` stays the panel heading, tooltip and accessible name. */
  short?: string;
  /** Shown after the label: an error count, a running spinner. */
  badge?: ReactNode;
}

export function TabPanel({
  prefix,
  id,
  active,
  children,
}: {
  prefix: string;
  id: string;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role="tabpanel"
      id={`${prefix}-panel-${id}`}
      aria-labelledby={`${prefix}-tab-${id}`}
      hidden={!active}
      className="tabpanel"
    >
      {children}
    </div>
  );
}

/** A section that collapses to its title and a one-line summary; the state is remembered. */
export function Collapsible({
  id,
  title,
  summary,
  children,
  reveal = 0,
  defaultOpen = true,
}: {
  id: string;
  title: string;
  summary: string;
  children: ReactNode;
  /** Whether the body starts open before the reader has chosen. */
  defaultOpen?: boolean;
  /** Opens the body each time it goes up (a link elsewhere asked for this part). */
  reveal?: number;
}) {
  const [open, setOpen] = useStoredFlag(`open.${id}`, defaultOpen);
  useEffect(() => {
    if (reveal > 0) setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when asked again
  }, [reveal]);
  const bodyId = `collapsible-${id.replace(/[^\w-]/g, "-")}`;
  return (
    <div className="collapsible">
      <div className="collapsible-head">
        <button
          type="button"
          className="link"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
        >
          <span aria-hidden="true">{open ? "▾ " : "▸ "}</span>
          {title}
        </button>
        {!open && (
          <span className="muted small collapsible-summary" data-testid={`summary-${id}`}>
            {summary}
          </span>
        )}
      </div>
      {open && (
        <div id={bodyId} className="collapsible-body">
          {children}
        </div>
      )}
    </div>
  );
}

export function Badge({ children, kind }: { children: ReactNode; kind?: "danger" | "busy" }) {
  return <span className={`badge tab-badge${kind ? ` ${kind}` : ""}`}>{children}</span>;
}
