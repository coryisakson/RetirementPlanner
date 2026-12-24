"""`what_if`: run the plan as it is and one or more variants side by side, never touching the draft.

Each variant is a list of the same edit operations the write tools take, applied to its own copy of
the plan's scenario. The variants run on the existing projection worker pool (in this process when
there are too few to be worth starting workers); the base comes from the projection cache. The
answer is the headline numbers of each, the change from the base, what was understood (so a
misheard question is caught before anyone relies on the numbers) and a suggested view: which
existing tab shows the difference best. `keep` applies one variant to the draft as an ordinary,
undoable edit.
"""

from __future__ import annotations

import copy
from collections.abc import Sequence
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from pydantic import ValidationError

from planner_api.assistant import fields as F
from planner_api.assistant.service import (
    Invalid,
    Outcome,
    _errors,
    deltas_between,
    headline_values,
)
from planner_api.plans import Headline, headline_of
from planner_api.pool import ProjectionPool
from planner_api.projection import rules_dir, verified_rules
from planner_engine.projection import Scenario, project
from planner_engine.rules import RulesBlockedError, TaxRules

if TYPE_CHECKING:
    from planner_api.assistant.service import Assistant

MAX_VARIANTS = 8


def headline_job(scenario: Scenario, rules: Sequence[TaxRules]) -> dict[str, Any]:
    """Worker function: the headline of one scenario as a plain dict, or why it cannot run."""
    try:
        return {"headline": headline_of(project(scenario, list(rules))).model_dump()}
    except RulesBlockedError as err:
        return {"error": str(err)}
    except ValueError as err:
        return {"error": str(err)}


def _headline_of(result: dict[str, Any]) -> Headline | None:
    return Headline(**result["headline"]) if "headline" in result else None


def _ops_of(raw: Any, where: str) -> list[dict[str, Any]]:
    if not isinstance(raw, list) or not raw or not all(isinstance(o, dict) for o in raw):
        raise Invalid(f"{where} must be a non-empty list of edit operations")
    return raw


def _subject(ops: list[dict[str, Any]]) -> dict[str, Any]:
    """Which existing view shows a change best: the account it touches, the retirement or claiming
    date, a return, or income (the cliffs chart)."""
    paths = [o.get("path", "") for o in ops if o.get("op") == "set_parameter"]
    accounts = {
        o["account_id"] for o in ops if o.get("op") == "update_account" and "account_id" in o
    }
    if any("fixed_return" in o for o in ops):
        return {
            "subject": "returns",
            "tab": "projection",
            "account_ids": sorted(accounts),
            "show": "the account's balance by year, one line per return, and its RMDs",
        }
    if any(
        p.endswith(("retirement_date", "claim_age_years", "claim_age_months", "pia_monthly"))
        for p in paths
    ):
        return {
            "subject": "retirement",
            "tab": "projection",
            "show": "total balance, spending covered and Social Security by year; shortfall years",
        }
    if any(p.endswith("wages") for p in paths):
        return {
            "subject": "income",
            "tab": "cliffs",
            "show": "federal tax and MAGI by year against the cliff lines",
        }
    if accounts or any(o.get("op") == "add_account" for o in ops):
        return {
            "subject": "account",
            "tab": "projection",
            "account_ids": sorted(accounts),
            "show": "the account's balance by year, then the household total",
        }
    return {"subject": "plan", "tab": "overview", "show": "the headline numbers"}


def _money_change(before: str | None, after: str | None) -> str | None:
    if before is None or after is None:
        return None
    return str(Decimal(after) - Decimal(before))


def run_what_if(
    assistant: Assistant,
    plan_id: int | None,
    changes: Any = None,
    variants: Any = None,
    keep: Any = None,
) -> dict[str, Any]:
    if (changes is None) == (variants is None):
        raise Invalid("Give either changes (one variant) or variants (several), not both.")
    if changes is not None:
        specs = [{"label": "With the change", "changes": _ops_of(changes, "changes")}]
    else:
        if not isinstance(variants, list) or not variants:
            raise Invalid("variants must be a non-empty list of {label, changes}")
        if len(variants) > MAX_VARIANTS:
            raise Invalid(f"at most {MAX_VARIANTS} variants at a time")
        specs = [
            {
                "label": str(v.get("label") or f"Variant {i + 1}") if isinstance(v, dict) else "",
                "changes": _ops_of(
                    v.get("changes") if isinstance(v, dict) else None, f"variant {i + 1}"
                ),
            }
            for i, v in enumerate(variants)
        ]
    if len({s["label"] for s in specs}) != len(specs):
        raise Invalid("variant labels must differ")

    snap = assistant.snapshot(assistant.resolve_plan(plan_id))
    prepared: list[tuple[dict[str, Any], Outcome | None, dict[str, Any] | None, str | None]] = []
    for spec in specs:
        scenario = copy.deepcopy(snap.scenario)
        try:
            outcome = assistant.apply_ops(scenario, spec["changes"])
            Scenario.model_validate(scenario)
            prepared.append((spec, outcome, scenario, None))
        except F.BadValue as err:
            prepared.append((spec, None, None, str(err)))
        except ValidationError as err:
            text = "; ".join(f"{e['path']}: {e['message']}" for e in _errors(err)[:5])
            prepared.append((spec, None, None, f"that edit makes the plan invalid: {text}"))
        except Exception as err:  # an AssistantError from the write path (unknown account, ...)
            msg = getattr(err, "message", None)
            if msg is None:
                raise
            prepared.append((spec, None, None, str(msg)))
    if changes is not None and prepared[0][3] is not None:
        raise Invalid(prepared[0][3])

    base, base_error = assistant.headline(snap.scenario)

    runnable = [(i, p[2]) for i, p in enumerate(prepared) if p[2] is not None]
    pool = ProjectionPool(rules_dir())
    results = pool(
        headline_job,
        [Scenario.model_validate(sc) for _, sc in runnable],
        verified_rules(rules_dir()),
    )
    # In a worker the rules load once per process; in this one they are the cached ones.
    by_index = {i: r for (i, _), r in zip(runnable, results, strict=True)}

    out_variants: list[dict[str, Any]] = []
    first: Headline | None = None
    for i, (spec, outcome, _scenario, error) in enumerate(prepared):
        entry: dict[str, Any] = {"label": spec["label"], "index": i}
        if outcome is not None:
            entry["reading"] = outcome.summary
            entry["changes"] = [c.out() for c in outcome.changes]
            if outcome.notes:
                entry["notes"] = outcome.notes
            result = by_index[i]
            head = _headline_of(result)
            if head is None:
                error = f"the engine cannot run this variant: {result['error']}"
            else:
                entry["headline"] = headline_values(head)
                entry["delta"] = deltas_between(base, head)
                entry["other"] = {
                    "lifetime_cliff_costs": {
                        "before": base.lifetime_cliff_costs if base else None,
                        "after": head.lifetime_cliff_costs,
                        "change": _money_change(
                            base.lifetime_cliff_costs if base else None, head.lifetime_cliff_costs
                        ),
                    },
                    "near_cliff_years": {
                        "before": base.near_cliff_years if base else None,
                        "after": head.near_cliff_years,
                    },
                    "shortfall_years": {
                        "before": base.shortfall_years if base else None,
                        "after": head.shortfall_years,
                    },
                }
                if first is None:
                    first = head
                else:
                    entry["delta_vs_first_variant"] = deltas_between(first, head)
        if error is not None:
            entry["error"] = error
        out_variants.append(entry)

    first_ok = next((s for s, o, _, e in prepared if o is not None and e is None), None)
    answer: dict[str, Any] = {
        "plan_id": snap.plan_id,
        "base": {"headline": headline_values(base)},
        "variants": out_variants,
        "view": _subject(first_ok["changes"] if first_ok else specs[0]["changes"]),
        "draft_unchanged": True,
        "rev": snap.rev,
    }
    if base_error:
        answer["base"]["error"] = base_error
    if keep is not None:
        answer.update(_keep(assistant, snap.plan_id, prepared, out_variants, keep))
    return answer


def _keep(
    assistant: Assistant,
    plan_id: int,
    prepared: list[tuple[dict[str, Any], Outcome | None, dict[str, Any] | None, str | None]],
    out_variants: list[dict[str, Any]],
    keep: Any,
) -> dict[str, Any]:
    """Apply the chosen variant's operations to the draft as one ordinary, undoable edit."""
    idx = next(
        (
            i
            for i, v in enumerate(out_variants)
            if keep == v["label"]
            or (isinstance(keep, int) and not isinstance(keep, bool) and keep == i)
        ),
        None,
    )
    if idx is None:
        labels = ", ".join(repr(v["label"]) for v in out_variants)
        raise Invalid(f"keep names no variant: use an index or one of {labels}")
    if "error" in out_variants[idx]:
        raise Invalid(f"cannot keep {out_variants[idx]['label']!r}: {out_variants[idx]['error']}")
    ops = prepared[idx][0]["changes"]
    kept = assistant.edit(
        plan_id,
        "what_if_keep",
        {"variant": out_variants[idx]["label"], "ops": ops},
        lambda s: assistant.apply_ops(s, copy.deepcopy(ops)),
    )
    return {
        "kept": out_variants[idx]["label"],
        "draft_unchanged": False,
        "applied": kept,
        "rev": kept["rev"],
    }
