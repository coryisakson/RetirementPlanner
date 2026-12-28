import type { ReactNode } from "react";

export interface PhoneCard {
  key: string;
  title: ReactNode;
  lines: [string, ReactNode][];
}

/** The phone (≤ 640px) view of a table whose columns are the options: one card per option, its
 * rows as a labelled list. Wider screens hide it (styles.css) and show the table, which is then
 * wrapped in `.has-phone-cards` so phones hide it. */
export default function PhoneCards({
  label,
  caption,
  cards,
}: {
  label: string;
  caption?: string;
  cards: PhoneCard[];
}) {
  return (
    <div className="phone-cards">
      {caption && <p className="phone-cards-caption">{caption}</p>}
      <ul aria-label={label}>
        {cards.map((c) => (
          <li key={c.key}>
            <p className="phone-card-title">{c.title}</p>
            <dl>
              {c.lines.map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}
