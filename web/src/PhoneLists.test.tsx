// Input-screens slice I-S10: on phones (≤ 640px) a RepeatingList is a stack of cards, the editor
// is a modal full-screen sheet, and the buttons are 44px. jsdom has no layout: the CSS is pinned.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import RepeatingList from "./RepeatingList";
import css from "./styles.css?raw";

interface Item {
  name: string;
  amount: number;
}

function phone(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => {
  // @ts-expect-error -- remove the stub again
  delete window.matchMedia;
});

function Harness() {
  const [items, setItems] = useState<Item[]>([
    { name: "Alex 401(k)", amount: 1000 },
    { name: "Bank", amount: 50 },
  ]);
  return (
    <RepeatingList<Item>
      label="Things"
      noun="thing"
      items={items}
      onChange={setItems}
      columns={[
        { header: "Name", cell: (t) => t.name },
        { header: "Type", cell: () => "Pre-tax" },
        { header: "Balance ($)", cell: (t) => t.amount, numeric: true },
      ]}
      itemName={(t) => t.name}
      newItem={() => ({ name: "New", amount: 0 })}
      renderEditor={(t, update) => (
        <label>
          Name
          <input value={t.name} onChange={(e) => update({ ...t, name: e.target.value })} />
        </label>
      )}
      warn={(t) => (t.amount < 100 ? "Balance looks low." : null)}
      empty="Things you own."
    />
  );
}

test("on a phone the list is cards, the whole card opens a modal sheet, Duplicate sits in it", () => {
  phone(true);
  render(<Harness />);
  expect(screen.queryByRole("table")).toBeNull();
  const list = () => within(screen.getByRole("list", { name: "Things" }));
  const cards = list().getAllByRole("listitem");
  expect(cards).toHaveLength(2);
  expect(cards[0]).toHaveTextContent("Alex 401(k)");
  expect(cards[0]).toHaveTextContent("1000");
  // The warning is written in the card, not a hover "!".
  expect(cards[1]).toHaveTextContent("Balance looks low.");
  expect(screen.queryByRole("button", { name: "Delete Bank" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Edit Alex 401(k)" }));
  expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
  fireEvent.click(screen.getByRole("button", { name: "Duplicate thing" }));
  expect(list().getAllByRole("listitem")).toHaveLength(3);
});

test("on a desktop the list stays a table and the panel is not modal", () => {
  phone(false);
  render(<Harness />);
  expect(screen.getByRole("table", { name: "Things" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Edit Bank" }));
  expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "false");
  expect(screen.queryByRole("button", { name: "Duplicate thing" })).toBeNull();
});

test("the phone stylesheet makes the sheet full screen with 44px buttons", () => {
  const at = css.indexOf("@media (max-width: 640px) {\n  /* The editor is a full-screen sheet");
  expect(at).toBeGreaterThan(0);
  const block = css.slice(at, css.indexOf("\n}\n", at));
  expect(block).toMatch(/\.drawer \{[^}]*top: 0;/);
  expect(block).toMatch(/min-height: 2\.75rem/);
});
