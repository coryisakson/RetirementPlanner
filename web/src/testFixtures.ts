import type { CliffYear, ProjectionResult, Scenario, YearRow } from "./api";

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

// 2026: ACA credit, $2,600 under the cliff (near with a $5,000 margin). 2027: over the cliff.
function cliffs(year: number): CliffYear {
  const over = year === 2027;
  return {
    magi: { aca: over ? "90000" : "82000", medicaid: over ? "90000" : "82000", irmaa: "82000" },
    coverage: { taxpayer: "aca", spouse: "aca" },
    aca: {
      status: over ? "over_cliff" : "credit",
      fpl_percent: over ? 401 : 387,
      applicable_figure: "0.0996",
      annual_contribution: "8167",
      benchmark: "21000",
      credit: over ? "0" : "12833",
      cliff_loss: over ? "12036" : "0",
      cliff_on: true,
    },
    medicaid: null,
    irmaa: null,
    aca_credit: over ? "0" : "12833",
    aca_cliff_loss: over ? "12036" : "0",
    irmaa_surcharge: "0",
    cliff_cost: over ? "12036" : "0",
    medicaid_eligible: [],
    headroom: [
      {
        cliff: "aca",
        label: "ACA 400% FPL subsidy cliff",
        magi: over ? "90000" : "82000",
        threshold: "84600",
        headroom: over ? null : "2600",
        over_by: over ? "5400" : null,
        near: !over,
        applies_to_year: year,
      },
    ],
    near: over ? [] : ["ACA 400% FPL subsidy cliff"],
    trace: [
      {
        step: "aca_contribution",
        description: "Form 8962 line 7: applicable figure",
        rules: { "aca.upper_limit_fpl": "4.00" },
        lines: { "7_applicable_figure": "0.0996" },
      },
    ],
  };
}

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
    cliffs: cliffs(year),
    thresholds: [
      { key: "bracket_22", label: "22% bracket starts", basis: "taxable_income", amount: "100800" },
      { key: "aca", label: "ACA 400% FPL subsidy cliff", basis: "magi", amount: "84600" },
    ],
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
    lifetime_aca_credit: "12833",
    lifetime_aca_cliff_loss: "12036",
    lifetime_irmaa_surcharge: "0",
    lifetime_cliff_costs: "12036",
    near_cliff_years: [2026],
    over_aca_cliff_years: [2027],
    medicaid_years: [],
    irmaa_years: [],
    irmaa_missing_lookback_years: [],
  },
};
