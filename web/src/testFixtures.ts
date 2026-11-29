import type { ProjectionResult, Scenario, YearRow } from "./api";

export const SAMPLE: Scenario = {
  name: "Test couple",
  start_year: 2026,
  end_year: 2027,
  filing_status: "mfj",
  taxpayer: {
    birth_date: "1968-03-15",
    retirement_date: "2030-07-01",
    wages: "150000.00",
    life_expectancy: 92,
    social_security: { pia_monthly: "3200.00", claim_age_years: 67, claim_age_months: 0 },
  },
  spouse: {
    birth_date: "1970-09-10",
    wages: "0.00",
    life_expectancy: 95,
    social_security: null,
  },
  accounts: [
    {
      account: {
        kind: "taxable",
        id: "brokerage",
        name: "Joint brokerage",
        owner: "taxpayer",
        balance: "380000.00",
        cost_basis: "240000.00",
      },
      asset_mix: { stocks: "0.70", bonds: "0.30" },
    },
    {
      account: {
        kind: "cash",
        id: "cash",
        name: "Savings",
        owner: "taxpayer",
        balance: "40000.00",
      },
    },
  ],
  spending: { annual: "105000.00", indexed: true, one_off: [] },
  assumptions: {
    inflation: "0.025",
    returns: { stocks: "0.06", bonds: "0.035", cash: "0.02", real_estate: "0.04" },
  },
};

function row(year: number, deflator: string, shortfall = "0.00"): YearRow {
  return {
    year,
    ages: { taxpayer: year - 1968, spouse: year - 1970 },
    rules_status: year === 2026 ? "verified" : "projected",
    rules_projected_from: year === 2026 ? null : 2026,
    deflator,
    working: { taxpayer: true, spouse: false },
    income: {
      wages: "150000.00",
      taxable_wages: "130800.00",
      social_security: "0.00",
      taxable_social_security: "0",
      pension: "0.00",
      interest: "800.00",
      ordinary_dividends: "5700.00",
      qualified_dividends: "5700.00",
      capital_gains: "0.00",
      taxable_distributions: "0.00",
    },
    withdrawals: [
      {
        account_id: "cash",
        purpose: "spending",
        treatment: "basis",
        amount: "20500.00",
        taxable: "0.00",
      },
    ],
    withdrawals_total: "20500.00",
    withdrawals_by_treatment: { basis: "20500.00" },
    rmd_required: "0.00",
    rmds: {},
    contributions: "31500.00",
    contributions_from_household: "24000.00",
    spending: "105000.00",
    agi: "137300",
    taxable_income: "105100",
    income_tax: "12290",
    niit: "0",
    additional_tax: "0.00",
    federal_tax: "12290",
    effective_rate: "0.0895",
    marginal_rate: "0.22",
    marginal_preferential_rate: "0.15",
    penalties: [],
    growth: "25000.00",
    surplus: "0.00",
    surplus_deposited: "0.00",
    shortfall,
    shortfall_flag: shortfall !== "0.00",
    start_balances: { brokerage: "380000.00", cash: "40000.00" },
    end_balances: { brokerage: "400000.00", cash: "20500.00" },
    end_total: "420500.00",
    trace: [
      {
        step: "rules",
        description: `Tax rules ${year}: verified`,
        rules: { inflation: "0.025" },
        lines: {},
      },
      {
        step: "gross_up",
        description: "Policy withdrawals raised to cover spending plus tax",
        rules: {},
        lines: { spending: "105000.00", tax: "12290" },
      },
    ],
  };
}

export const RESULT: ProjectionResult = {
  scenario_name: "Test couple",
  start_year: 2026,
  end_year: 2027,
  return_path: "fixed (stocks 0.06, bonds 0.035, cash 0.02, real_estate 0.04)",
  inflation: "0.025",
  rows: [row(2026, "1"), row(2027, "1.025", "1000.00")],
  summary: {
    years: 2,
    lifetime_federal_tax: "24580",
    lifetime_additional_tax: "0.00",
    shortfall_years: [2027],
    first_rmd_year: null,
    social_security_start: { taxpayer: null, spouse: null },
    ending_balance: "420500.00",
    ending_balance_real: "410243.90",
  },
};
