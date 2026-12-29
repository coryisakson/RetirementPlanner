import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { expect, test } from "vitest";
import type { PropertyPlan, Scenario } from "./api";
import { LocationPanel } from "./LocationPanel";
import { MCCALL, SAMPLE, STUTTGART } from "./testFixtures";
import { fakeServer, openDrawer, showHelp } from "./testServer";

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const LOT: PropertyPlan = {
  id: "lot",
  label: "Synthetic lot",
  location_id: "us-id-mccall",
  value: "400000.00",
  growth: null,
  sold_year: null,
  rented: false,
};

/** Opens a folded section (the sale part starts closed). */
function openSection(title: string) {
  const b = screen.getByRole("button", { name: new RegExp(title) });
  if (b.getAttribute("aria-expanded") === "false") fireEvent.click(b);
}

function plan(properties?: PropertyPlan[], home = false): Scenario {
  return {
    ...SAMPLE,
    locations: [STUTTGART, MCCALL],
    location_timeline: [],
    properties,
    home: home ? { value: "500000.00", location_id: "us-id-mccall" } : null,
  };
}

function Harness({ start, onScenario }: { start: Scenario; onScenario: (s: Scenario) => void }) {
  const [s, setS] = useState(start);
  return (
    <LocationPanel
      scenario={s}
      onChange={(next) => {
        setS(next);
        onScenario(next);
      }}
    />
  );
}

test("a property has Sale and Rental subsections with help text", () => {
  fakeServer();
  wrap(<Harness start={plan([LOT])} onScenario={() => {}} />);
  openDrawer("Synthetic lot");
  openSection("Property 1: sale");
  expect(screen.getByText("Property 1: sale")).toBeTruthy();
  expect(screen.getByText("Property 1: rental")).toBeTruthy();
  expect(showHelp(null, "Cost basis (today's $, blank: value)")).toHaveTextContent(
    /A loss is not taxed and not carried over/,
  );
  expect(showHelp(null, "Depreciate")).toHaveTextContent(/Straight line over 27.5 years/);
  // plans saved before schema 19 have none of the fields: defaults are shown
  expect((screen.getByLabelText("Property 1 selling costs") as HTMLInputElement).value).toBe("6");
  expect((screen.getByLabelText("Property 1 vacancy") as HTMLInputElement).value).toBe("5");
  expect((screen.getByLabelText("Property 1 monthly rent") as HTMLInputElement).value).toBe("0");
  expect((screen.getByLabelText("Property 1 depreciate") as HTMLInputElement).checked).toBe(true);
});

test("sale fields are stored as decimals and the proceeds account lists taxable and cash only", () => {
  fakeServer();
  let last: Scenario = plan([LOT]);
  wrap(<Harness start={plan([LOT])} onScenario={(s) => (last = s)} />);
  openDrawer("Synthetic lot");
  openSection("Property 1: sale");
  fireEvent.change(screen.getByLabelText("Property 1 cost basis"), { target: { value: "300000" } });
  fireEvent.change(screen.getByLabelText("Property 1 selling costs"), { target: { value: "7.5" } });
  // Reinvesting is an explicit option, off until ticked (owner decision, 2026-12-29).
  expect(screen.queryByLabelText("Property 1 proceeds account")).toBeNull();
  expect(last.properties![0].sale_proceeds_to ?? null).toBeNull();
  const tick = screen.getByLabelText(/^Reinvest the proceeds/);
  expect(tick).not.toBeChecked();
  fireEvent.click(tick);
  const select = screen.getByLabelText("Property 1 proceeds account") as HTMLSelectElement;
  const options = Array.from(select.options).map((o) => o.value);
  expect(options).toEqual(["brokerage", "cash"]);
  expect(last.properties![0].sale_proceeds_to).toBe("brokerage");
  fireEvent.change(select, { target: { value: "cash" } });
  const p = last.properties![0];
  expect(p.purchase_basis).toBe("300000");
  expect(p.selling_cost_pct).toBe("0.075");
  expect(p.sale_proceeds_to).toBe("cash");
  // blank basis means the start value; the first account again means the default
  fireEvent.change(screen.getByLabelText("Property 1 cost basis"), { target: { value: "" } });
  fireEvent.click(screen.getByLabelText(/^Reinvest the proceeds/));
  expect(last.properties![0].purchase_basis).toBeNull();
  expect(last.properties![0].sale_proceeds_to).toBeNull();
  // out of range selling costs are not committed
  fireEvent.change(screen.getByLabelText("Property 1 selling costs"), { target: { value: "25" } });
  expect(last.properties![0].selling_cost_pct).toBe("0.075");
});

test("rental fields are stored with their units", () => {
  fakeServer();
  let last: Scenario = plan([LOT]);
  wrap(<Harness start={plan([LOT])} onScenario={(s) => (last = s)} />);
  openDrawer("Synthetic lot");
  fireEvent.change(screen.getByLabelText("Property 1 monthly rent"), { target: { value: "2500" } });
  // Typed as a percent (I-S4), stored as the same decimal as before.
  fireEvent.change(screen.getByLabelText("Property 1 rent growth"), { target: { value: "3" } });
  fireEvent.change(screen.getByLabelText("Property 1 vacancy"), { target: { value: "8" } });
  fireEvent.change(screen.getByLabelText("Property 1 rental expenses"), {
    target: { value: "4200" },
  });
  fireEvent.click(screen.getByLabelText("Property 1 depreciate"));
  fireEvent.change(screen.getByLabelText("Property 1 depreciable basis"), {
    target: { value: "250000" },
  });
  expect(last.properties![0]).toMatchObject({
    monthly_rent: "2500",
    rent_growth: "0.03",
    vacancy_pct: "0.08",
    rental_expenses_annual: "4200",
    depreciate: false,
    depreciable_basis: "250000",
  });
  fireEvent.change(screen.getByLabelText("Property 1 rent growth"), { target: { value: "" } });
  expect(last.properties![0].rent_growth).toBeNull();
});

test("the home has a Sale section only: sold year, primary residence, no rental", () => {
  fakeServer();
  let last: Scenario = plan(undefined, true);
  wrap(<Harness start={plan(undefined, true)} onScenario={(s) => (last = s)} />);
  openSection("Home: sale");
  expect(screen.queryByText("Home: rental")).toBeNull();
  expect((screen.getByLabelText("Primary residence") as HTMLInputElement).checked).toBe(true);
  fireEvent.change(screen.getByLabelText("Home sold year"), { target: { value: "2040" } });
  fireEvent.click(screen.getByLabelText("Primary residence"));
  fireEvent.change(screen.getByLabelText("Home cost basis"), { target: { value: "320000" } });
  expect(last.home).toMatchObject({
    sold_year: 2040,
    primary_residence: false,
    purchase_basis: "320000",
  });
});
