"""Alternative holdings: the presets table (the single source of the defaults), the assumed return
and the step-up at death.

A holding is physical metals, a metals ETF of the grantor-trust type, crypto (not a fund), art and
collectibles, or anything else the user values by hand. Each preset sets a tax class and defaults;
every default is stored on the holding and can be edited. They are labelled assumptions, not
forecasts: the real return is added to the inflation assumption, the holding cost (insurance,
storage, fund expense) is taken from the return every year, and the cost to sell reduces what a
sale brings in.

Tax classes (rules/2026.yaml `federal.collectibles_max_rate`, docs/ALTERNATIVE_HOLDINGS.md):
- `collectible`: long-term gain taxed at ordinary rates capped at 28% (IRC 1(h)(4) and (5)).
- `property`: long-term gain at the normal 0/15/20% capital-gain rates (crypto is property,
  Notice 2014-21).
"""

from __future__ import annotations

from decimal import Decimal
from typing import Literal

from planner_engine.accounts.models import AlternativeAccount
from planner_engine.accounts.money import Share
from planner_engine.tax.common import Frozen

AltPresetId = Literal["gold", "silver", "other_metals", "crypto", "art_collectibles", "other"]
AltForm = Literal["physical", "etf"]
AltTaxClass = Literal["collectible", "property"]


class AltCosts(Frozen):
    holding_cost: Share
    sale_cost: Share


class AltPreset(Frozen):
    label: str
    tax_class: AltTaxClass
    real_return: Decimal  # added to the inflation assumption
    volatility: Share  # annual standard deviation, used only where a run draws random returns
    # Costs by form ("physical", "etf") for metals; the single key "any" for everything else.
    costs: dict[str, AltCosts]
    note: str = ""

    @property
    def forms(self) -> tuple[str, ...]:
        return tuple(k for k in self.costs if k != "any")

    def defaults(self, form: str | None) -> dict[str, Decimal | str]:
        c = self.costs["any"] if "any" in self.costs else self.costs[form or "physical"]
        return {
            "tax_class": self.tax_class,
            "real_return": self.real_return,
            "volatility": self.volatility,
            "holding_cost": c.holding_cost,
            "sale_cost": c.sale_cost,
        }


# How the UI names each class ("Taxed as: ..."); the rates themselves are in rules/2026.yaml.
TAX_CLASS_LABELS: dict[str, str] = {
    "collectible": "collectible (28% cap)",
    "property": "property (normal capital-gains rates)",
}


def _c(holding: str, sale: str) -> AltCosts:
    return AltCosts(holding_cost=Decimal(holding), sale_cost=Decimal(sale))


_METAL_NOTE = (
    "Physical metal is a collectible for tax, and so is a metals ETF of the GLD/SLV grantor-trust "
    "type: long-term gain is taxed at your ordinary rate but never above 28%. Physical metal costs "
    "insurance and storage to hold and a dealer spread to sell; a fund costs a small expense ratio."
)

ALT_PRESETS: dict[str, AltPreset] = {
    "gold": AltPreset(
        label="Gold",
        tax_class="collectible",
        real_return=Decimal("0.010"),
        volatility=Decimal("0.16"),
        costs={"physical": _c("0.006", "0.03"), "etf": _c("0.004", "0.002")},
        note=_METAL_NOTE,
    ),
    "silver": AltPreset(
        label="Silver",
        tax_class="collectible",
        real_return=Decimal("0.010"),
        volatility=Decimal("0.28"),
        costs={"physical": _c("0.008", "0.06"), "etf": _c("0.005", "0.003")},
        note=_METAL_NOTE + " Silver swings more than gold and its dealer spread is wider.",
    ),
    "other_metals": AltPreset(
        label="Other metals (platinum, palladium)",
        tax_class="collectible",
        real_return=Decimal("0.010"),
        volatility=Decimal("0.24"),
        costs={"physical": _c("0.008", "0.06")},
        note=_METAL_NOTE,
    ),
    "crypto": AltPreset(
        label="Crypto (held directly)",
        tax_class="property",
        real_return=Decimal("0.020"),
        volatility=Decimal("0.65"),
        costs={"any": _c("0.003", "0.01")},
        note=(
            "Crypto is property for tax: long-term gain at the normal 0/15/20% rates. It is very "
            "volatile. The default is deliberately NOT based on history: the price history is "
            "short and will not repeat. Treat every number as an assumption."
        ),
    ),
    "art_collectibles": AltPreset(
        label="Art and collectibles",
        tax_class="collectible",
        real_return=Decimal("0.005"),
        volatility=Decimal("0.20"),
        costs={"any": _c("0.010", "0.15")},
        note=(
            "Art, antiques, wine, stamps, coins and classic cars are collectibles: long-term gain "
            "never above 28%. They can take months to sell, and auction and dealer fees (about "
            "15% by default) come off the price. The value is your own estimate."
        ),
    ),
    "other": AltPreset(
        label="Other",
        tax_class="collectible",
        real_return=Decimal("0.000"),
        volatility=Decimal("0.15"),
        costs={"any": _c("0", "0.05")},
        note=(
            "The conservative choice: no real growth, taxed as a collectible. Switch the tax "
            "class if the holding is ordinary property."
        ),
    ),
}


def default_form(preset: str) -> str | None:
    """`physical` for metals (they can also be `etf`), None for presets without a form."""
    spec = ALT_PRESETS[preset]
    return "physical" if spec.forms else None


def alt_rate(account: AlternativeAccount, inflation: Decimal) -> Decimal:
    """The assumed annual return: inflation + real return - holding cost."""
    return inflation + account.real_return - account.holding_cost


def stepped_up(account: AlternativeAccount) -> AlternativeAccount:
    """Heirs: basis stepped up to the value at death (IRC 1014(a)(1)); no sale cost is applied at
    death, the value is taken as entered."""
    return account.model_copy(update={"cost_basis": account.balance})
