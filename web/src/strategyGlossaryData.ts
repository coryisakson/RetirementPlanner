import type { ConversionKind, MarketModel, SpendingKind, WithdrawalKind } from "./api";

/** One option of a picker in the Active strategy bar, in plain English: what it does and when it fits. */
export interface GlossaryEntry {
  definition: string;
}

export type PickerId = "spending" | "withdrawal" | "conversion" | "market" | "switches" | "dollars";
export type DollarsKind = "nominal" | "real";
/** The on/off plan switches of the bar; each can be on at once (except the two Social Security ones). */
export type SwitchKind = "never_claim" | "claim_early" | "reinvest_surplus" | "aca_cliff";

/** Definitions of every option of the four Active strategy pickers, keyed by picker and option
 * value. The `Record` types make a new option fail to compile until it has an entry, and
 * `StrategyGlossary.test.tsx` checks the options the bar really renders. */
export const STRATEGY_GLOSSARY: {
  spending: Record<SpendingKind, GlossaryEntry>;
  withdrawal: Record<WithdrawalKind, GlossaryEntry>;
  conversion: Record<ConversionKind, GlossaryEntry>;
  market: Record<MarketModel, GlossaryEntry>;
  switches: Record<SwitchKind, GlossaryEntry>;
  dollars: Record<DollarsKind, GlossaryEntry>;
} = {
  spending: {
    fixed: {
      definition:
        "Spend the amount you entered in the Budget and Market panel, raised with inflation each year if that box is ticked. Simple and predictable; it ignores how the portfolio is doing.",
    },
    fixed_real: {
      definition:
        "The classic 4% rule: take a set percentage of the starting portfolio in year one, then the same amount raised with inflation. Fits a plan that wants steady spending and can accept the risk of running low in a long bad stretch.",
    },
    constant_percent: {
      definition:
        "Spend a fixed percentage of the portfolio's current balance each year. Spending rises after good years and falls after bad ones, so the portfolio shrinks instead of running out, but the income can swing.",
    },
    buckets: {
      definition:
        "Hold a few years of spending in cash, more years in bonds, and the rest in growth assets; spend from the safe buckets and refill them from growth. Fits people who want to avoid selling stocks after a drop.",
    },
    guardrails: {
      definition:
        "Guyton-Klinger: spend an inflation-adjusted amount, but cut it when the withdrawal rate climbs above an upper band and raise it when the rate falls below a lower band. Fits a plan that can flex spending to protect the portfolio.",
    },
    floor_ceiling: {
      definition:
        "Spend a percentage of the balance, but never less than a floor or more than a ceiling (in real dollars). Fits a plan that wants responsive spending with a guaranteed minimum and a cap.",
    },
    vpw: {
      definition:
        "Variable percentage withdrawal: the share spent each year is set by your age and your stock and bond mix, so it rises as you get older. Fits a plan that wants to use up the portfolio over a chosen lifetime.",
    },
    rmd: {
      definition:
        "Spend the portfolio divided by the IRS life-expectancy divisor for your age, the same rule that sets required minimum distributions. Spending grows as a share of the balance with age and the portfolio is not exhausted early.",
    },
    essentials: {
      definition:
        "Split spending into essentials, always paid, and discretionary, which is cut by a set share when the portfolio falls below a set share of where it started. Fits a plan that can trim extras in bad markets but not the basics.",
    },
  },
  withdrawal: {
    baseline: {
      definition:
        "Draw from cash first, then taxable accounts, then pre-tax accounts (401(k) and IRA), and Roth last. The usual default: it defers tax, but a large pre-tax balance can mean big forced withdrawals later.",
    },
    proportional: {
      definition:
        "Draw from every account in proportion to its balance. Keeps the mix of account types steady; it spreads taxable income evenly rather than minimizing it in any year.",
    },
    pretax_first: {
      definition:
        "Draw from pre-tax accounts (401(k) and IRA) first, ahead of taxable and Roth money. Fits a bridge to Social Security when you want income in low-tax early years and smaller required withdrawals later.",
    },
    bracket_fill: {
      definition:
        "Draw pre-tax money up to the top of a tax bracket you choose, then take the rest from taxable accounts, then Roth. Fits a plan that wants to use the cheaper brackets every year.",
    },
    tax_minimizing: {
      definition:
        "Tries the candidate withdrawal orders and keeps the one with the lowest tax. Fits a plan that wants the engine to search rather than pick a fixed rule.",
    },
    cap_fill: {
      definition:
        "In years with ACA marketplace coverage, spend cash, basis and Roth first and take pre-tax money only up to an income cap that protects the premium subsidy. Any need beyond that shows as a shortfall rather than breaking the cap.",
    },
  },
  conversion: {
    none: {
      definition:
        "Never convert pre-tax money to Roth. Simplest, and fits a plan whose pre-tax balance is small or whose tax rate will not rise.",
    },
    fixed: {
      definition:
        "Convert the same dollar amount from pre-tax to Roth every year. Easy to follow; it does not adjust to your tax bracket.",
    },
    fill_to_bracket: {
      definition:
        "Each year convert just enough to fill your income up to the top of a tax bracket you choose. Fits low-income years before Social Security and required withdrawals begin.",
    },
    fill_to_threshold: {
      definition:
        "Each year convert up to a limit such as the first Medicare IRMAA surcharge tier, the ACA subsidy cliff or the Medicaid line. Fits a plan that wants conversions without triggering a health-cost jump.",
    },
    schedule: {
      definition:
        "A set list of conversion amounts by year, such as one the optimizer suggested. Fits a plan that has already found the amounts it wants.",
    },
  },
  market: {
    fixed: {
      definition:
        "One steady return per asset class, as entered in the Budget and Market panel. Quick and easy to read, with no range of outcomes and no success rate.",
    },
    lognormal: {
      definition:
        "Monte Carlo (correlated lognormal returns): runs many random return paths that move together the way stocks, bonds and cash tend to. Gives a success rate and a range of outcomes; the same seed gives the same answer.",
    },
    bootstrap: {
      definition:
        "Block bootstrap of history: builds return paths by re-using blocks of real historical years in new orders. Keeps the look of real markets, such as runs of bad years, without repeating one exact history.",
    },
    historical: {
      definition:
        "Historical replay: runs real history once for each possible start year, such as a retiree who began in 1966 or 2000. Shows how the plan would have fared in each actual past.",
    },
    stress: {
      definition:
        "Runs a few set bad scenarios, such as poor returns in the first years of retirement or a decade of high inflation. Fits checking the worst cases rather than the likely ones.",
    },
  },
  switches: {
    never_claim: {
      definition:
        "Models retirement as if nobody is ever paid Social Security, spouse and survivor benefits included. Your saved benefit and claim ages are kept for when you untick it. Fits testing whether the plan works without the program.",
    },
    claim_early: {
      definition:
        "Everyone with a benefit claims at 62, with the early-claim reduction, and the benefit left after tax is invested in its own account instead of being spent. Fits comparing an early claim that is put to work against waiting for a larger check. It cannot be combined with never claiming.",
    },
    aca_cliff: {
      definition:
        "A what-if on the law rather than on you: whether the ACA premium credit stops above 400% of the poverty line. The default follows the tax rules file; On or Off overrides it for the whole plan. Fits testing how a plan holds up if the enhanced subsidies return or end.",
    },
    reinvest_surplus: {
      definition:
        "In years when nobody works, cash left after spending and tax is deposited in the brokerage or cash account you choose. Off (the default), that cash is spent and shown as extra spending. Working years are not affected: only yearly contributions on an account are invested then.",
    },
  },
  dollars: {
    nominal: {
      definition:
        "The actual dollar amount you would see at the time: the balance on a statement, a tax bill, a fixed pension. Figures grow with inflation, so a number 20 years out looks bigger than the same buying power today. Example: $100,000 received in 20 years is $100,000 nominal.",
    },
    real: {
      definition:
        "The same amounts adjusted for inflation, in the dollars of the plan's start year, so they show what the money can buy and compare with what you spend today. Example: at 3% inflation, $100,000 received in 20 years is about $55,000 real (100,000 / 1.03^20). Returns work the same way: 7% nominal with 3% inflation is about 3.9% real. Real figures are easier to judge; do not mix the two, for example by growing money at a nominal rate while keeping spending flat in start-year dollars, which makes a plan look much better than it is.",
    },
  },
};
