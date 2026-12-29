import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, test } from "vitest";
import type { InheritanceResult, ProjectionResult, Scenario } from "./api";
import EstateFields, { equalShares } from "./EstateFields";
import InheritancePanel from "./InheritancePanel";
import { RESULT, SAMPLE } from "./testFixtures";

const TRACE = { step: "estate_tax", description: "Federal estate tax", rules: {}, lines: {} };

const INHERITANCE: InheritanceResult = {
  events: [
    {
      year: 2055,
      decedents: ["spouse"],
      survivor: null,
      location_id: null,
      location_name: "",
      gross_estate: "1000000",
      debts: "0",
      to_spouse: "0",
      to_heirs: "1000000",
      estate_taxes: {
        spouse: { taxable_estate: "1000000", tax: "0", unused_exclusion: "0", trace: TRACE },
      },
      estate_tax: "0",
      inheritance_tax: "0",
      inheritance_tax_to_spouse: "0",
      local_lines: [],
      heirs: [
        {
          heir_id: "jordan",
          name: "Jordan",
          relationship: "child",
          received: "1000000",
          debts: "0",
          estate_tax: "0",
          inheritance_tax: "0",
          income_tax: "40000",
          net: "960000",
          accounts: [
            {
              account_id: "ira",
              account_name: "IRA",
              kind: "pretax",
              heir_id: "jordan",
              share: "200000",
              value: "200000",
              rule: "ten_year_annual_rmd",
              rule_text: "10-year rule: empty by the end of 2065",
              policy: "even",
              growth_rate: "0.05",
              income_tax: "40000",
              income_tax_nominal: "45000",
              after_tax: "160000",
              basis_step_up: "0",
              schedule: [
                {
                  year: 2056,
                  heir_age: 58,
                  start_balance: "200000",
                  required: "6000",
                  distribution: "20000",
                  taxable: "20000",
                  heir_tax: "4400",
                  after_tax: "15600",
                  marginal_rate: "0.22",
                  divisor: "33.3",
                },
              ],
              candidates: { even: "40000", "back-loaded": "52000" },
            },
          ],
        },
      ],
      blocked: [],
      notes: [],
      trace: [TRACE],
    },
  ],
  gross_estate: "1000000",
  debts: "0",
  estate_tax: "0",
  inheritance_tax: "0",
  heirs_income_tax: "40000",
  tax_on_heirs: "40000",
  net_to_heirs: "960000",
  net_to_heirs_real: "400000",
  by_heir: { jordan: "960000" },
  policy: "tax_minimizing",
  method: "Estate value at death -> taxes -> net.",
  blocked: [],
  notes: [],
};

test("inheritance panel shows the waterfall, the schedule and the math", () => {
  const result: ProjectionResult = { ...RESULT, inheritance: INHERITANCE };
  render(<InheritancePanel result={result} real={false} />);
  const table = screen.getByRole("table", { name: "Inheritance waterfall" });
  expect(within(table).getByText("= Left to heirs").closest("tr")?.textContent).toContain(
    "$960,000",
  );
  expect(
    within(table)
      .getByText(/Income tax heirs pay/)
      .closest("tr")?.textContent,
  ).toContain("$40,000");
  expect(screen.getByText(/10-year rule: empty by the end of 2065/)).toBeTruthy();
  expect(screen.getByRole("table", { name: "Schedule IRA to jordan" })).toBeTruthy();
  expect(screen.getByText(/Schedules tried/).textContent).toContain("back-loaded $52,000");
  expect(screen.getByText("Show the math (2055)")).toBeTruthy();
});

test("inheritance panel without heirs asks for them; blocked values are named", () => {
  render(<InheritancePanel result={{ ...RESULT, inheritance: null }} real={false} />);
  expect(screen.getByText(/No heirs entered/)).toBeTruthy();
  const blocked = { ...INHERITANCE, blocked: ["location:it-sulmona.inheritance.bands"] };
  render(<InheritancePanel result={{ ...RESULT, inheritance: blocked }} real={false} />);
  expect(screen.getByRole("alert").textContent).toContain("it-sulmona.inheritance.bands");
});

test("the waterfall's first header cell has a (visually hidden) name", () => {
  const result: ProjectionResult = { ...RESULT, inheritance: INHERITANCE };
  render(<InheritancePanel result={result} real={false} />);
  const table = screen.getByRole("table", { name: "Inheritance waterfall" });
  const first = within(table).getAllByRole("columnheader")[0]!;
  expect(first.textContent?.trim()).not.toBe("");
});

test("equal shares sum to exactly one", () => {
  const s = equalShares(["a", "b", "c"]);
  expect(s.map((x) => x.share)).toEqual(["0.333333", "0.333333", "0.333334"]);
});

function Harness({ onScenario }: { onScenario: (s: Scenario) => void }) {
  const [s, setS] = useState<Scenario>(SAMPLE);
  return (
    <EstateFields
      scenario={s}
      onChange={(patch) => {
        const next = { ...s, ...patch };
        setS(next);
        onScenario(next);
      }}
    />
  );
}

test("estate sub-headings are h3, not h4 (no skipped heading level)", () => {
  render(<Harness onScenario={() => {}} />);
  expect(screen.getByRole("heading", { level: 3, name: "Who gets each account" })).toBeTruthy();
  expect(screen.queryAllByRole("heading", { level: 4 })).toEqual([]);
});

/** Add a heir through the draft: name, birth date and income are required and start empty. */
function addHeir(name: string, income = "60000") {
  fireEvent.click(screen.getByRole("button", { name: "Add heir" }));
  const draft = screen.getByRole("dialog", { name: "New heir" });
  const add = within(draft).getByRole("button", { name: "Add heir" });
  expect(within(draft).getByLabelText("Heir name")).toHaveValue("");
  expect(within(draft).getByLabelText("Birth date")).toHaveValue("");
  expect(within(draft).getByLabelText(/^Other income/)).toHaveValue(null);
  expect(add).toBeDisabled();
  fireEvent.change(within(draft).getByLabelText("Heir name"), { target: { value: name } });
  fireEvent.change(within(draft).getByLabelText("Birth date"), {
    target: { value: "2001-02-03" },
  });
  fireEvent.change(within(draft).getByLabelText(/^Other income/), { target: { value: income } });
  fireEvent.click(add);
}

test("a new heir's draft writes nothing until Add", () => {
  let last: Scenario | null = null;
  render(<Harness onScenario={(s) => (last = s)} />);
  fireEvent.click(screen.getByRole("button", { name: "Add heir" }));
  const draft = screen.getByRole("dialog", { name: "New heir" });
  fireEvent.change(within(draft).getByLabelText("Heir name"), { target: { value: "Never" } });
  fireEvent.click(within(draft).getByRole("button", { name: "Cancel" }));
  expect(last).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("heirs and beneficiary designations are edited into the scenario", () => {
  let last: Scenario = SAMPLE;
  render(<Harness onScenario={(s) => (last = s)} />);
  addHeir("Kim");
  expect(last.estate?.heirs.length).toBe((SAMPLE.estate?.heirs.length ?? 0) + 1);
  expect(last.estate!.heirs.at(-1)).toMatchObject({
    name: "Kim",
    birth_date: "2001-02-03",
    income: "60000",
  });
  const heir = last.estate!.heirs[last.estate!.heirs.length - 1];
  const account = SAMPLE.accounts[0].account;
  fireEvent.change(
    screen.getByRole("combobox", { name: `Beneficiary of ${account.name || account.id}` }),
    { target: { value: heir.id } },
  );
  expect(last.estate?.designations).toEqual([
    { account_id: account.id, primary: [{ beneficiary: heir.id, share: "1" }] },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Edit Kim" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete heir" }));
  expect(last.estate?.designations).toEqual([]);
});

test("heirs are summary rows with a drawer; Delete also drops their designations", () => {
  let last: Scenario = SAMPLE;
  render(<Harness onScenario={(s) => (last = s)} />);
  addHeir("Lee");
  const heir = last.estate!.heirs.at(-1)!;
  const table = screen.getByRole("table", { name: "Heirs" });
  expect(within(table).getByRole("row", { name: new RegExp(heir.name) })).toHaveTextContent(
    "$60,000",
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit Lee" }));
  const dialog = screen.getByRole("dialog", { name: heir.name });
  fireEvent.change(within(dialog).getByLabelText("Heir name"), { target: { value: "Sam" } });
  expect(last.estate!.heirs.at(-1)!.name).toBe("Sam");
  expect(screen.getByRole("dialog", { name: "Sam" })).toBeTruthy();
  // An heir is a person, not a template: there is no Duplicate (input-screens.md §13.2).
  expect(screen.queryByRole("button", { name: "Duplicate Sam" })).toBeNull();
  const account = SAMPLE.accounts[0].account;
  fireEvent.change(
    screen.getByRole("combobox", { name: `Beneficiary of ${account.name || account.id}` }),
    { target: { value: heir.id } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete Sam" }));
  expect(last.estate!.designations).toEqual([]);
});

test("heirs breakdown shows a property line and the properties note", () => {
  const first = INHERITANCE.events[0];
  const heir = first.heirs[0];
  const event = {
    ...first,
    notes: ["Properties: Synthetic lot 400,000.00 passes with step-up; sale not modelled"],
    heirs: [
      {
        ...heir,
        accounts: [
          {
            ...heir.accounts[0],
            account_id: "property:lot",
            account_name: "Synthetic lot",
            kind: "property",
            value: "400000",
            share: "400000",
            rule: "none",
            rule_text: "Property: basis stepped up to the value at death (IRC 1014)",
            income_tax: "0",
            after_tax: "400000",
            schedule: [],
            candidates: {},
          },
        ],
      },
    ],
  };
  const inh = { ...INHERITANCE, events: [event] };
  render(<InheritancePanel result={{ ...RESULT, inheritance: inh }} real={false} />);
  const table = screen.getByRole("table", { name: "Inherited by Jordan" });
  expect(within(table).getByText("Synthetic lot").closest("tr")?.textContent).toContain("$400,000");
  expect(within(table).getByText("(property)")).toBeTruthy();
  expect(screen.getByText(/Properties: Synthetic lot/)).toBeTruthy();
});
