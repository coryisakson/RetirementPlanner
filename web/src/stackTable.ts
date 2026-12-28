// Props for the parts of a `.stack-table`. On phones its rows become cards (styles.css). The
// table parts are then blocks, which drops their implicit roles, so the roles are set explicitly,
// and each cell names its column, which the card shows as the cell's caption.
export const stackTable = { role: "table" } as const;
export const rowgroup = { role: "rowgroup" } as const;
export const row = { role: "row" } as const;
export const colHead = { scope: "col", role: "columnheader" } as const;
export const rowHead = { scope: "row", role: "rowheader" } as const;
export const cell = (label: string) => ({ role: "cell", "data-label": label }) as const;
