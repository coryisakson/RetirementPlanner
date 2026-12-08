import { useRef, type KeyboardEvent } from "react";
import { useStoredFlag, type TabDef } from "./Tabs";

export interface NavGroup {
  id: string;
  label: string;
  /** Panels are `${prefix}-panel-${tab id}`, tabs `${prefix}-tab-${tab id}`. */
  prefix: string;
  tabs: TabDef[];
  active: string;
  onSelect: (id: string) => void;
}

/** One or two letters for the collapsed rail: the initials of the first two words, else the
 * first two letters. */
function monogram(text: string): string {
  const words = text.split(/\s+/).filter(Boolean);
  return words.length > 1 ? words[0][0] + words[1][0] : text.slice(0, 2);
}

function GroupList({
  group,
  current,
  rail,
}: {
  group: NavGroup;
  /** This group holds the selected panel. */
  current: boolean;
  rail: boolean;
}) {
  const [open, setOpen] = useStoredFlag(`nav.open.${group.id}`, true);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const { tabs } = group;
  const onKey = (e: KeyboardEvent, i: number) => {
    const n = tabs.length;
    const next: Record<string, number> = {
      ArrowDown: (i + 1) % n,
      ArrowUp: (i - 1 + n) % n,
      Home: 0,
      End: n - 1,
    };
    const j = next[e.key];
    if (j === undefined) return;
    e.preventDefault();
    group.onSelect(tabs[j].id);
    refs.current[j]?.focus();
  };
  const bodyId = `nav-group-${group.id}`;
  return (
    <div className="side-group">
      <button
        type="button"
        className="side-group-head"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden="true">{open ? "▾ " : "▸ "}</span>
        <span className="side-group-label">{group.label}</span>
      </button>
      <div id={bodyId} hidden={!open}>
        {open && (
          <div role="tablist" aria-label={group.label} aria-orientation="vertical">
            {tabs.map((t, i) => (
              <button
                key={t.id}
                ref={(el) => {
                  refs.current[i] = el;
                }}
                type="button"
                role="tab"
                className="side-item"
                id={`${group.prefix}-tab-${t.id}`}
                aria-selected={current && t.id === group.active}
                aria-controls={`${group.prefix}-panel-${t.id}`}
                tabIndex={t.id === group.active ? 0 : -1}
                title={t.label}
                onClick={() => group.onSelect(t.id)}
                onKeyDown={(e) => onKey(e, i)}
              >
                <span className="side-mono" aria-hidden="true">
                  {monogram(t.short ?? t.label)}
                </span>
                <span className="side-short" aria-hidden="true">
                  {t.short ?? t.label}
                </span>
                <span className="visually-hidden">{t.label}</span>
                {t.badge && <> {t.badge}</>}
              </button>
            ))}
          </div>
        )}
      </div>
      {rail && <hr className="side-rule" />}
    </div>
  );
}

/** Grouped vertical tabs (WAI-ARIA tabs, vertical): up/down arrows, Home and End move within a
 * group. Each group remembers its own tab; only the group in `activeGroup` shows a selected one. */
export default function Sidebar({
  label,
  groups,
  activeGroup,
}: {
  label: string;
  groups: NavGroup[];
  activeGroup: string;
}) {
  const [rail, setRail] = useStoredFlag("navRail", false);
  const toggle = rail ? "Expand navigation" : "Collapse navigation";
  return (
    <nav className={`sidebar${rail ? " rail" : ""}`} aria-label={label}>
      <button
        type="button"
        className="side-rail-toggle secondary"
        aria-expanded={!rail}
        title={toggle}
        onClick={() => setRail(!rail)}
      >
        <span aria-hidden="true">{rail ? "»" : "«"}</span>
        <span className="visually-hidden">{toggle}</span>
      </button>
      {groups.map((g) => (
        <GroupList key={g.id} group={g} current={g.id === activeGroup} rail={rail} />
      ))}
    </nav>
  );
}
