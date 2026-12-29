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
const CABIN: PropertyPlan = { ...LOT, id: "cabin", label: "Synthetic cabin", value: "150000.00" };

function plan(properties?: PropertyPlan[]): Scenario {
  return {
    ...SAMPLE,
    locations: [STUTTGART, MCCALL],
    location_timeline: [],
    properties,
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

test("renders N properties with their fields", () => {
  fakeServer();
  wrap(<Harness start={plan([LOT, CABIN])} onScenario={() => {}} />);
  // Summary rows first, the fields in the drawer of the row being edited.
  const lot = screen.getByRole("row", { name: /Synthetic lot/ });
  expect(lot).toHaveTextContent("$400,000");
  expect(screen.getByRole("row", { name: /Synthetic cabin/ })).toHaveTextContent("$150,000");
  expect(screen.getByRole("row", { name: /Total/ })).toHaveTextContent("$550,000");
  openDrawer("Synthetic lot");
  expect(screen.getByDisplayValue("Synthetic lot")).toBeTruthy();
  // A money box drops ".00" (and shows "$400,000" while not focused).
  expect(screen.getByDisplayValue("400000")).toBeTruthy();
  expect(screen.getByLabelText("Property 1 located at")).toBeTruthy();
  openDrawer("Synthetic cabin");
  expect(screen.getByDisplayValue("Synthetic cabin")).toBeTruthy();
  expect(screen.getByDisplayValue("150000")).toBeTruthy();
  expect(screen.getByLabelText("Property 2 located at")).toBeTruthy();
});

test("add, edit and remove round-trip through the scenario", () => {
  fakeServer();
  // Stuttgart is listed first; the new property starts where you live now (L-S1).
  const start = { ...plan(), location: MCCALL };
  let last: Scenario = start;
  wrap(<Harness start={start} onScenario={(s) => (last = s)} />);
  fireEvent.click(screen.getByRole("button", { name: "Add a property" }));
  // A draft: the value starts empty (no made-up $400,000) and nothing is written before Add.
  expect(screen.getByLabelText("Property 1 value")).toHaveValue(null);
  expect(screen.getByLabelText("Property 1 located at")).toHaveValue(MCCALL.id);
  const add = screen.getByRole("button", { name: "Add property" });
  expect(add).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Property 1 value"), { target: { value: "425000" } });
  expect(last.properties ?? []).toHaveLength(0);
  fireEvent.click(add);
  expect(last.properties).toHaveLength(1);
  const added = last.properties![0];
  expect(added.rented).toBe(false);
  expect(added.location_id).toBe(MCCALL.id);
  expect(added.value).toBe("425000");
  openDrawer("Property 1");

  fireEvent.change(screen.getByLabelText("Property 1 label"), { target: { value: "Lake lot" } });
  fireEvent.change(screen.getByLabelText("Property 1 located at"), {
    target: { value: "us-id-mccall" },
  });
  // Growth is typed as a percent (I-S4) and stored as the same decimal as before.
  fireEvent.change(screen.getByLabelText("Property 1 growth"), { target: { value: "3" } });
  fireEvent.change(screen.getByLabelText("Property 1 sold year"), { target: { value: "2045" } });
  fireEvent.click(screen.getByLabelText("Property 1 rented"));
  expect(last.properties![0]).toEqual({
    id: added.id,
    label: "Lake lot",
    location_id: "us-id-mccall",
    value: "425000",
    growth: "0.03",
    sold_year: 2045,
    rented: true,
    assessed_ratio: "1",
  });

  // Blank growth means inflation (null); blank sold year means never.
  fireEvent.change(screen.getByLabelText("Property 1 growth"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Property 1 sold year"), { target: { value: "" } });
  expect(last.properties![0].growth).toBeNull();
  expect(last.properties![0].sold_year).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Add a property" }));
  fireEvent.change(screen.getByLabelText("Property 2 value"), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "Add property" }));
  expect(new Set(last.properties!.map((p) => p.id)).size).toBe(2);
  openDrawer("Lake lot");
  fireEvent.click(screen.getByRole("button", { name: "Delete property" }));
  expect(last.properties).toHaveLength(1);
  expect(last.properties![0].id).not.toBe(added.id);
});

test("assessed / market value (%) per property: default 100, stored as a ratio, help shown", () => {
  fakeServer();
  let last: Scenario = plan([LOT]);
  wrap(<Harness start={plan([LOT])} onScenario={(s) => (last = s)} />);
  openDrawer("Synthetic lot");
  const field = screen.getByLabelText("Property 1 assessed ratio") as HTMLInputElement;
  expect(field.value).toBe("100"); // a plan saved before schema 18 has no ratio
  const tip = showHelp(null, "Assessed / market value (%)");
  expect(tip).toHaveTextContent(/Counties tax assessed value/);
  expect(tip).toHaveTextContent(/The estate always uses market value/);
  fireEvent.change(field, { target: { value: "80" } });
  expect(last.properties![0].assessed_ratio).toBe("0.8");
  expect(field.value).toBe("80");
  // Out-of-range input is not committed.
  fireEvent.change(field, { target: { value: "0" } });
  fireEvent.change(field, { target: { value: "200" } });
  expect(last.properties![0].assessed_ratio).toBe("0.8");
});

test("assessed / market value (%) for the home", () => {
  fakeServer();
  let last: Scenario = plan();
  const start = { ...plan(), home: { value: "500000.00", location_id: "us-id-mccall" } };
  wrap(<Harness start={start} onScenario={(s) => (last = s)} />);
  const field = screen.getByLabelText("Home assessed ratio") as HTMLInputElement;
  expect(field.value).toBe("100");
  fireEvent.change(field, { target: { value: "85" } });
  expect(last.home?.assessed_ratio).toBe("0.85");
  expect(last.home?.value).toBe("500000.00");
});

test("rows warn about a location not in the plan; Duplicate gets a new id", () => {
  fakeServer();
  let last: Scenario = plan([{ ...LOT, location_id: "nowhere" }]);
  wrap(<Harness start={last} onScenario={(s) => (last = s)} />);
  expect(screen.getByTitle("Its location is not in this plan")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Duplicate Synthetic lot" }));
  expect(last.properties!.map((p) => p.id)).toEqual(["lot", "property-2"]);
  expect(last.properties![1].label).toBe("Synthetic lot copy");
});
