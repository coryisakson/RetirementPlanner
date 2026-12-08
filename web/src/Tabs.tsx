import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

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
export function useStoredFlag(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(() => {
    const v = load(key);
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

/** The selected tab for `param`, kept in the URL hash (so a reload or a shared link reopens it)
 * and in localStorage (so opening the plan from the list lands on the last tab used). */
export function useTabState(
  param: string,
  ids: readonly string[],
  fallback: string,
): [string, (id: string) => void] {
  const read = () => {
    const v = hashParams().get(param) ?? load(`tab.${param}`);
    return v !== null && ids.includes(v) ? v : fallback;
  };
  const [tab, setTab] = useState(read);
  useEffect(() => {
    const onHash = () => setTab(read());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read() only depends on the URL
  }, []);
  const select = (id: string) => {
    setTab(id);
    store(`tab.${param}`, id);
    const base = window.location.hash.split("?")[0] || "#/";
    const p = hashParams();
    p.set(param, id);
    // replaceState: no hashchange event and no history entry per tab click.
    window.history.replaceState(null, "", `${base}?${p.toString()}`);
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

/** WAI-ARIA tabs: arrow keys, Home and End move between tabs and select them. */
export function TabBar({
  label,
  prefix,
  tabs,
  active,
  onSelect,
}: {
  label: string;
  prefix: string;
  tabs: TabDef[];
  active: string;
  onSelect: (id: string) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent, i: number) => {
    const n = tabs.length;
    const next: Record<string, number> = {
      ArrowRight: (i + 1) % n,
      ArrowLeft: (i - 1 + n) % n,
      Home: 0,
      End: n - 1,
    };
    const j = next[e.key];
    if (j === undefined) return;
    e.preventDefault();
    onSelect(tabs[j].id);
    refs.current[j]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="tabbar">
      {tabs.map((t, i) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="tab"
          id={`${prefix}-tab-${t.id}`}
          aria-selected={t.id === active}
          aria-controls={`${prefix}-panel-${t.id}`}
          tabIndex={t.id === active ? 0 : -1}
          onClick={() => onSelect(t.id)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.label}
          {t.badge && <> {t.badge}</>}
        </button>
      ))}
    </div>
  );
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
}: {
  id: string;
  title: string;
  summary: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useStoredFlag(`open.${id}`, true);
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
