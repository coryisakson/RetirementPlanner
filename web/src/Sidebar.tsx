import { useRef, useState, type KeyboardEvent } from "react";
import { NavIcon } from "./icons";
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

function GroupList({
  group,
  current,
  rail,
  onTip,
}: {
  group: NavGroup;
  /** This group holds the selected panel. */
  current: boolean;
  rail: boolean;
  /** Show (label, anchor) or hide (null) the rail's label flyout. */
  onTip: (label: string | null, anchor?: HTMLElement) => void;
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
                title={rail ? undefined : t.label}
                onClick={() => group.onSelect(t.id)}
                onKeyDown={(e) => onKey(e, i)}
                onMouseEnter={(e) => rail && onTip(t.label, e.currentTarget)}
                onFocus={(e) => rail && onTip(t.label, e.currentTarget)}
                onMouseLeave={() => onTip(null)}
                onBlur={() => onTip(null)}
              >
                <NavIcon id={t.id} />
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
  // The flyout is position: fixed at the item's viewport rect, so the nav's scroll container
  // (overflow-y: auto) cannot clip it. It is decoration: the items keep their own accessible names.
  const [tip, setTip] = useState<{ text: string; top: number; left: number } | null>(null);
  const onTip = (text: string | null, anchor?: HTMLElement) => {
    if (text === null || !anchor) return setTip(null);
    const r = anchor.getBoundingClientRect();
    setTip({ text, top: r.top + r.height / 2, left: r.right });
  };
  return (
    <nav
      className={`sidebar${rail ? " rail" : ""}`}
      aria-label={label}
      onKeyDown={(e) => e.key === "Escape" && setTip(null)}
    >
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
        <GroupList key={g.id} group={g} current={g.id === activeGroup} rail={rail} onTip={onTip} />
      ))}
      {rail && tip && (
        <div className="side-flyout" aria-hidden="true" style={{ top: tip.top, left: tip.left }}>
          {tip.text}
        </div>
      )}
    </nav>
  );
}
