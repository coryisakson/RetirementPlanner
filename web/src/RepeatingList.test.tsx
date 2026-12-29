import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import RepeatingList from "./RepeatingList";

interface Item {
  name: string;
  amount: number;
}

let latest: Item[] = [];

function Harness({
  initial,
  reorder,
  withTypes,
}: {
  initial: Item[];
  reorder?: boolean;
  withTypes?: boolean;
}) {
  const [items, setItems] = useState(initial);
  return (
    <RepeatingList<Item>
      label="Things"
      noun="thing"
      items={items}
      onChange={(next) => {
        latest = next;
        setItems(next);
      }}
      columns={[
        { header: "Name", cell: (t) => t.name },
        { header: "Amount ($)", cell: (t) => t.amount, numeric: true },
      ]}
      itemName={(t) => t.name}
      newItem={(type) => ({ name: type ? `New ${type}` : "New thing", amount: 0 })}
      renderEditor={(t, update) => (
        <label>
          Name
          <input value={t.name} onChange={(e) => update({ ...t, name: e.target.value })} />
        </label>
      )}
      empty="Things you own."
      reorder={reorder}
      types={withTypes ? [["a", "Type A"]] : undefined}
      totals={(all) => ["Total", all.reduce((s, t) => s + t.amount, 0)]}
      warn={(t) => (t.amount < 0 ? "Amount is negative" : null)}
    />
  );
}

const ITEMS: Item[] = [
  { name: "Alpha", amount: 10 },
  { name: "Beta", amount: -5 },
];

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

test("empty state explains the list and offers Add, which opens the drawer on a new item", () => {
  render(<Harness initial={[]} />);
  expect(screen.getByText("Things you own.")).toBeInTheDocument();
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add thing" }));
  expect(latest).toEqual([{ name: "New thing", amount: 0 }]);
  const drawer = screen.getByRole("dialog", { name: "New thing" });
  expect(drawer).toHaveAttribute("aria-modal", "false");
});

test("the type picker adds an item of that type and opens it", () => {
  render(<Harness initial={[]} withTypes />);
  fireEvent.change(screen.getByLabelText("Add thing"), { target: { value: "a" } });
  expect(latest[0].name).toBe("New a");
  expect(screen.getByRole("dialog", { name: "New a" })).toBeInTheDocument();
});

test("rows are a table with right-aligned numbers, a totals row and a warning", () => {
  render(<Harness initial={ITEMS} />);
  const table = screen.getByRole("table", { name: "Things" });
  expect(within(table).getByRole("columnheader", { name: "Amount ($)" })).toHaveClass("num");
  expect(within(table).getByRole("cell", { name: "10" })).toHaveClass("num");
  expect(within(table).getByText("Total").closest("tfoot")).not.toBeNull();
  expect(within(table).getByText("5")).toBeInTheDocument();
  expect(screen.getByTitle("Amount is negative")).toBeInTheDocument();
  expect(screen.getAllByRole("img", { name: /Warning/ })).toHaveLength(1);
});

test("Edit opens the drawer, edits apply live, Close and Esc close it and focus returns", () => {
  render(<Harness initial={ITEMS} />);
  const edit = screen.getByRole("button", { name: "Edit Alpha" });
  fireEvent.click(edit);
  const drawer = screen.getByRole("dialog", { name: "Alpha" });
  expect(within(drawer).getByLabelText("Name")).toHaveFocus(); // the first field
  fireEvent.change(within(drawer).getByLabelText("Name"), { target: { value: "Alpha 2" } });
  expect(latest[0].name).toBe("Alpha 2");
  expect(screen.getByRole("dialog", { name: "Alpha 2" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Edit Alpha 2" })).toHaveFocus();

  fireEvent.click(screen.getByRole("button", { name: "Edit Beta" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" }); // Esc in the panel
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Edit Beta" })).toHaveFocus();
});

test("Duplicate appends a copy and opens it", () => {
  render(<Harness initial={ITEMS} />);
  fireEvent.click(screen.getByRole("button", { name: "Duplicate Alpha" }));
  expect(latest).toHaveLength(3);
  expect(latest[2]).toEqual(ITEMS[0]);
  expect(screen.getByRole("dialog", { name: "Alpha" })).toBeInTheDocument();
});

test("Delete removes the row and Undo puts it back in place; the toast expires after 5 s", () => {
  render(<Harness initial={ITEMS} />);
  fireEvent.click(screen.getByRole("button", { name: "Delete Alpha" }));
  expect(latest.map((t) => t.name)).toEqual(["Beta"]);
  expect(screen.getByRole("status")).toHaveTextContent("Deleted Alpha");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(latest.map((t) => t.name)).toEqual(["Alpha", "Beta"]);
  expect(screen.queryByRole("status")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Delete Beta" }));
  expect(screen.getByRole("status")).toBeInTheDocument();
  act(() => {
    vi.advanceTimersByTime(5100);
  });
  expect(screen.queryByRole("status")).toBeNull();
});

test("Move up/down reorders only when the caller opts in, and the open drawer follows its item", () => {
  const { unmount } = render(<Harness initial={ITEMS} />);
  expect(screen.queryByRole("button", { name: /Move Alpha/ })).toBeNull();
  unmount();

  render(<Harness initial={ITEMS} reorder />);
  expect(screen.getByRole("button", { name: "Move Alpha up" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Move Beta down" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Edit Alpha" }));
  fireEvent.click(screen.getByRole("button", { name: "Move Alpha down" }));
  expect(latest.map((t) => t.name)).toEqual(["Beta", "Alpha"]);
  expect(screen.getByRole("dialog", { name: "Alpha" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Move Alpha up" }));
  expect(latest.map((t) => t.name)).toEqual(["Alpha", "Beta"]);
});
