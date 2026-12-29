// UX I-S4 (input-screens.md §20, criteria 9 and 10): money and percent boxes, inputMode, the wheel
// guard, ages next to dates, and names instead of roles. Synthetic values only.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { expect, test } from "vitest";
import type { MortgagePlan, PropertyPlan, Scenario } from "./api";
import EstateFields from "./EstateFields";
import { MoneyInput, PercentInput } from "./FormFields";
import { ageInYearText, ageOn } from "./format";
import { personNames } from "./labels";
import { MortgageSection } from "./LocationPanel";
import { groupDigits } from "./NumberInput";
import OneOffSpendingFields from "./OneOffSpending";
import { PersonFields, PersonIncomeFields } from "./ScenarioForm";
import { MCCALL, SAMPLE, STUTTGART } from "./testFixtures";
import { fakeServer, openDrawer } from "./testServer";

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function Money({ start = "11000.00" }: { start?: string }) {
  const [v, setV] = useState(start);
  return (
    <>
      <MoneyInput label="Yearly spending" per="yr" value={v} onChange={setV} />
      <output data-testid="money">{v}</output>
    </>
  );
}

test("a money box shows $, the unit and thousands separators, and keeps the plain number", () => {
  render(<Money />);
  const box = screen.getByLabelText("Yearly spending") as HTMLInputElement;
  expect(box).toHaveAttribute("inputmode", "decimal");
  const affix = box.closest(".affix") as HTMLElement;
  expect(affix).toHaveAttribute("data-prefix", "$");
  expect(affix).toHaveAttribute("data-suffix", "/yr");
  // Not focused: "11,000" is drawn over the box; the box itself holds the number.
  expect(box.value).toBe("11000");
  expect(affix.querySelector(".affix-shown")).toHaveAttribute("data-shown", "11,000");
  expect(box).toHaveClass("shows-grouped");
  // Focused: the plain number to edit, nothing drawn over it.
  fireEvent.focus(box);
  expect(affix.querySelector(".affix-shown")).toBeNull();
  fireEvent.change(box, { target: { value: "1234567.5" } });
  expect(screen.getByTestId("money")).toHaveTextContent("1234567.5");
  fireEvent.blur(box);
  expect(affix.querySelector(".affix-shown")).toHaveAttribute("data-shown", "1,234,567.5");
});

test("a money box with cents is valid (a mortgage payment of $1,896.20 is not 'a whole number')", () => {
  render(<Money start="1896.20" />);
  const box = screen.getByLabelText("Yearly spending") as HTMLInputElement;
  expect(box.value).toBe("1896.20");
  expect(box.validity.valid).toBe(true);
});

test("groupDigits groups the whole part only and leaves other text alone", () => {
  expect(groupDigits("1000")).toBe("1,000");
  expect(groupDigits("999")).toBe("999");
  expect(groupDigits("-1234567.891")).toBe("-1,234,567.891");
  expect(groupDigits("")).toBe("");
  expect(groupDigits("-")).toBe("-");
});

test("the mouse wheel over a focused number box leaves the box and does not change it", () => {
  render(<Money start="5000" />);
  const box = screen.getByLabelText("Yearly spending");
  box.focus();
  expect(document.activeElement).toBe(box);
  fireEvent.wheel(box, { deltaY: -100 });
  expect(document.activeElement).not.toBe(box);
  expect(screen.getByTestId("money")).toHaveTextContent("5000");
});

test("a percent box has % inside and inputMode decimal; it stores the same decimal", () => {
  function Pct() {
    const [v, setV] = useState("0.025");
    return (
      <>
        <PercentInput label="Inflation" value={v} onChange={setV} />
        <output data-testid="pct">{v}</output>
      </>
    );
  }
  render(<Pct />);
  const box = screen.getByLabelText("Inflation (%)") as HTMLInputElement;
  expect(box.value).toBe("2.5");
  expect(box).toHaveAttribute("inputmode", "decimal");
  expect(box.closest(".affix")).toHaveAttribute("data-suffix", "%");
  fireEvent.change(box, { target: { value: "3" } });
  expect(screen.getByTestId("pct")).toHaveTextContent("0.03");
});

const MORTGAGE: MortgagePlan = {
  balance: "300000.00",
  annual_rate: "0.065",
  monthly_payment: "1896.20",
  remaining_months: 300,
  escrow_annual: "0.00",
  escrow_property_tax: "0.00",
  policy: "keep",
};
const PROPERTY: PropertyPlan = {
  id: "lot",
  label: "Synthetic lot",
  location_id: "us-id-mccall",
  value: "400000.00",
  growth: "0.035",
  sold_year: null,
  rented: true,
  monthly_rent: "2000.00",
  rent_growth: "0.0275",
};

test("mortgage rate, rent growth and property growth are typed as percents", () => {
  fakeServer();
  let last: Scenario | null = null;
  const start: Scenario = {
    ...SAMPLE,
    locations: [STUTTGART, MCCALL],
    location_timeline: [],
    mortgage: MORTGAGE,
    properties: [PROPERTY],
  };
  function Harness() {
    const [s, setS] = useState(start);
    return (
      <MortgageSection
        scenario={s}
        onChange={(next) => {
          setS(next);
          last = next;
        }}
      />
    );
  }
  wrap(<Harness />);
  const rate = screen.getByLabelText("Annual rate (%)") as HTMLInputElement;
  expect(rate.value).toBe("6.5");
  expect(screen.getByLabelText("Balance owed").closest(".affix")).toHaveAttribute(
    "data-prefix",
    "$",
  );
  expect(screen.getByLabelText(/^Monthly payment/).closest(".affix")).toHaveAttribute(
    "data-suffix",
    "/mo",
  );
  // No label or help asks for a decimal rate any more.
  expect(screen.queryByText(/0\.065 = 6\.5%/)).toBeNull();
  fireEvent.change(rate, { target: { value: "7.25" } });
  expect(last!.mortgage!.annual_rate).toBe("0.0725");
});

/** The mortgage and property section on a scenario it keeps, reporting each change. */
function Stateful({ start, onScenario }: { start: Scenario; onScenario: (s: Scenario) => void }) {
  const [s, setS] = useState(start);
  return (
    <MortgageSection
      scenario={s}
      onChange={(next) => {
        setS(next);
        onScenario(next);
      }}
    />
  );
}

/** A scenario without its null and absent values (a blank optional box sends null on blur, as it
 * did before I-S4; the server reads null and absent alike). */
const withoutNulls = (s: unknown) => JSON.parse(JSON.stringify(s, (_, v) => v ?? undefined));

test("a saved plan is not rewritten: focusing and leaving every box changes no value", () => {
  // The percent boxes show the saved decimals as percents and the money boxes drop ".00"; neither
  // may write anything back, so a saved plan gives identical results.
  fakeServer();
  let calls = 0;
  let sent: Scenario | null = null;
  const start: Scenario = {
    ...SAMPLE,
    locations: [STUTTGART, MCCALL],
    location_timeline: [],
    mortgage: MORTGAGE,
    properties: [PROPERTY],
    estate: {
      heirs: [
        {
          id: "heir-1",
          name: "Riley",
          relationship: "child",
          birth_date: "1995-05-01",
          income: "60000.00",
          filing_status: "single",
        },
      ],
      designations: [],
      heir_policy: "tax_minimizing",
      spouse_election: "treat_as_own",
      survivor_spending_share: "0.75",
      pension_survivor_share: "0.5",
    },
  };
  const { container } = wrap(
    <>
      <Stateful start={start} onScenario={(s) => (sent = s)} />
      <EstateFields scenario={start} onChange={() => (calls += 1)} />
    </>,
  );
  const touchAll = () => {
    const boxes = container.querySelectorAll<HTMLInputElement>("input[data-number-input]");
    for (const box of boxes) {
      fireEvent.focus(box);
      fireEvent.blur(box);
    }
    return boxes.length;
  };
  expect(touchAll()).toBeGreaterThanOrEqual(8);
  // The property's growth and rent growth live in its drawer.
  openDrawer("Synthetic lot");
  expect(screen.getByLabelText("Property 1 rent growth")).toHaveValue(2.75);
  expect(screen.getByLabelText("Property 1 growth")).toHaveValue(3.5);
  touchAll();
  expect(calls).toBe(0);
  if (sent) expect(withoutNulls(sent)).toEqual(withoutNulls(start));
});

test("people are named, never Taxpayer or Spouse; ages show next to dates", () => {
  const named: Scenario = {
    ...SAMPLE,
    taxpayer: { ...SAMPLE.taxpayer, name: "Alex" },
    spouse: { ...SAMPLE.spouse!, name: "" },
  };
  render(
    <>
      <PersonFields owner="taxpayer" person={named.taxpayer} startYear={2026} onChange={() => {}} />
      <PersonFields owner="spouse" person={named.spouse!} startYear={2026} onChange={() => {}} />
      <PersonIncomeFields owner="taxpayer" person={named.taxpayer} onChange={() => {}} />
      <PersonIncomeFields owner="spouse" person={named.spouse!} onChange={() => {}} />
    </>,
  );
  const alex = screen.getByRole("group", { name: "Alex" });
  const spouse = screen.getByRole("group", { name: "Your spouse" });
  expect(screen.getByRole("group", { name: "Alex: wages and Social Security" })).toBeTruthy();
  expect(
    screen.getByRole("group", { name: "Your spouse: wages and Social Security" }),
  ).toBeTruthy();
  expect(document.body).not.toHaveTextContent(/Taxpayer|Spouse\b/);
  // Born 1968-03-15: 58 in 2026; retires 2030-07-01 at 62; life expectancy 92 is 2060.
  expect(within(alex).getByText("age 58 in 2026")).toBeTruthy();
  expect(within(alex).getByText("age 62")).toBeTruthy();
  expect(within(alex).getByText("in 2060")).toBeTruthy();
  expect(within(spouse).getByText("age 56 in 2026")).toBeTruthy();
  // The hint stays outside the label: the field's name is still its label.
  expect(within(alex).getByLabelText("Birth date")).toHaveAttribute("type", "date");
  expect(within(alex).getByLabelText("Life expectancy (age)")).toHaveAttribute(
    "inputmode",
    "numeric",
  );
  // The money boxes carry their unit.
  expect(
    within(screen.getByRole("group", { name: "Alex: wages and Social Security" }))
      .getByLabelText("Social Security PIA, monthly (today's $)")
      .closest(".affix"),
  ).toHaveAttribute("data-suffix", "/mo");
});

test("ageOn counts the birthday itself; ageInYearText needs a full birth date", () => {
  expect(ageOn("1968-03-15", "2030-03-14")).toBe(61);
  expect(ageOn("1968-03-15", "2030-03-15")).toBe(62);
  expect(ageOn("1968-03-15", "")).toBeNull();
  expect(ageOn("", "2030-03-15")).toBeNull();
  expect(ageInYearText("1968-03-15", 2026)).toBe("age 58 in 2026");
  expect(ageInYearText("", 2026)).toBe("");
});

test("personNames falls back to You and Your spouse; the beneficiary choices use the name", () => {
  expect(personNames({ taxpayer: { name: "" }, spouse: { name: "  " } })).toEqual({
    taxpayer: "You",
    spouse: "Your spouse",
  });
  const s: Scenario = { ...SAMPLE, spouse: { ...SAMPLE.spouse!, name: "Sam" } };
  render(<EstateFields scenario={s} onChange={() => {}} />);
  const choice = screen.getAllByRole("combobox", { name: /^Beneficiary of/ })[0];
  const options = within(choice)
    .getAllByRole("option")
    .map((o) => o.textContent);
  expect(options).toContain("Sam, then the heirs equally");
  expect(options).toContain("Sam only");
  expect(options.join(" ")).not.toMatch(/Spouse/);
});

test("one-time cost labels say that year's dollars, not nominal", () => {
  const { container } = render(
    <OneOffSpendingFields
      scenario={{ ...SAMPLE, spending: { ...SAMPLE.spending, one_off: [] } }}
      onChange={() => {}}
    />,
  );
  const labels = [...container.querySelectorAll("label")].map((l) => l.textContent ?? "");
  expect(labels.some((l) => l.startsWith("First-year amount (that year's dollars)"))).toBe(true);
  expect(labels.filter((l) => /nominal/i.test(l))).toEqual([]);
});
