"""The command layer: what a chat client may read and change, one call per tool.

Every write is an edit of a copy of the plan's current scenario (the draft, or the latest version
when there is no draft), validated with `Scenario.model_validate`, stored as a new draft revision
with `source="chat"` and answered with what changed (field, before, after), the new revision and
the headline deltas (net to heirs, ending balance, lifetime federal tax, first shortfall year).
Nothing here saves a version unless the autosave setting says so, and nothing writes a draft from a
what-if.

The projections for the deltas run before the write transaction opens: the projection cache
writes through its own connection, which would wait on an open write transaction.
"""

from __future__ import annotations

import copy
import json
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, ClassVar

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from planner_api.assistant import fields as F
from planner_api.assistant.settings import autosave_enabled
from planner_api.db.models import Plan
from planner_api.diff import diff_json
from planner_api.drafts import (
    NothingToUndo,
    change_event,
    dump,
    effective_scenario,
    undo_draft,
    write_draft,
)
from planner_api.events import EventBus
from planner_api.plans import Headline, add_version, headline_from_json
from planner_api.projection import cached_projection
from planner_api.projection_cache import ProjectionCache
from planner_engine.projection import Scenario

ACCOUNT_KINDS = ("cash", "taxable", "traditional_ira", "roth_ira", "employer_plan", "hsa")
DEFAULT_MIX = {"stocks": "0.60", "bonds": "0.40"}
DELTA_KEYS = ("net_to_heirs", "ending_balance", "lifetime_federal_tax", "first_shortfall_year")


class AssistantError(Exception):
    """A request the command layer refuses; `message` is written for the person to read."""

    def __init__(self, message: str, errors: list[dict[str, Any]] | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.errors = errors or []


class NotFound(AssistantError):
    pass


class Invalid(AssistantError):
    pass


class Conflict(AssistantError):
    pass


@dataclass
class Change:
    """One field of an edit, in the words of the read-back."""

    path: str
    label: str
    before: str
    after: str

    def out(self) -> dict[str, str]:
        return {"field": self.label, "path": self.path, "before": self.before, "after": self.after}


@dataclass
class Outcome:
    changes: list[Change]
    summary: str
    notes: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class Snapshot:
    plan_id: int
    name: str
    rev: int
    scenario: dict[str, Any]
    has_draft: bool


def headline_values(h: Headline | None) -> dict[str, Any]:
    if h is None:
        return {k: None for k in DELTA_KEYS}
    return {
        "net_to_heirs": h.net_to_heirs,
        "ending_balance": h.ending_balance,
        "lifetime_federal_tax": h.lifetime_federal_tax,
        "first_shortfall_year": h.first_shortfall_year,
    }


def deltas_between(before: Headline | None, after: Headline | None) -> dict[str, Any]:
    """Each headline number before and after; money also carries `change` (after - before)."""
    b, a = headline_values(before), headline_values(after)
    out: dict[str, Any] = {}
    for key in DELTA_KEYS:
        entry: dict[str, Any] = {"before": b[key], "after": a[key]}
        if key != "first_shortfall_year" and b[key] is not None and a[key] is not None:
            entry["change"] = str(Decimal(a[key]) - Decimal(b[key]))
        out[key] = entry
    return out


def _errors(err: ValidationError) -> list[dict[str, Any]]:
    return [
        {"path": ".".join(str(p) for p in e["loc"]), "message": e["msg"]}
        for e in err.errors(include_url=False, include_context=False)
    ]


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:40] or "account"


def _find(scenario: dict[str, Any], account_id: str) -> dict[str, Any]:
    for item in scenario.get("accounts", []):
        if item["account"]["id"] == account_id:
            return item  # type: ignore[no-any-return]
    ids = ", ".join(i["account"]["id"] for i in scenario.get("accounts", []))
    raise NotFound(f"No account with id {account_id!r}. Accounts: {ids}")


def _mix(value: Any) -> dict[str, str]:
    """An asset mix as fractions; percentages (summing to 100) are accepted too."""
    if not isinstance(value, dict) or not value:
        raise F.BadValue('asset_mix is like {"stocks": 60, "bonds": 40}')
    parts = {str(k): Decimal(str(v)) for k, v in value.items()}
    total = sum(parts.values(), Decimal(0))
    if total == 100:
        parts = {k: v / 100 for k, v in parts.items()}
    elif total != 1:
        raise F.BadValue("asset_mix must add up to 100 (percent) or 1")
    return {k: format(v.normalize(), "f") for k, v in parts.items()}


def _mix_text(mix: dict[str, str]) -> str:
    return ", ".join(f"{F.show('rate', v)} {k.replace('_', ' ')}" for k, v in mix.items())


class Assistant:
    """Reads and edits for chat clients. One instance per app (`app.state.assistant`)."""

    def __init__(
        self, sessions: sessionmaker[Session], cache: ProjectionCache, bus: EventBus
    ) -> None:
        self.sessions = sessions
        self.cache = cache
        self.bus = bus

    # --- reading --------------------------------------------------------------------------------

    def resolve_plan(self, plan_id: int | None) -> int:
        """The plan asked for, or the most recently changed one that is not archived."""
        with self.sessions() as db:
            if plan_id is not None:
                if db.get(Plan, plan_id) is None:
                    raise NotFound(f"There is no plan {plan_id}.")
                return plan_id
            row = db.scalar(
                select(Plan.id)
                .where(Plan.archived.is_(False))
                .order_by(Plan.updated_at.desc(), Plan.id.desc())
            )
            if row is None:
                raise NotFound("There are no plans yet.")
            return int(row)

    def snapshot(self, plan_id: int) -> Snapshot:
        with self.sessions() as db:
            plan = db.get(Plan, plan_id)
            if plan is None:
                raise NotFound(f"There is no plan {plan_id}.")
            scenario, _ = effective_scenario(plan)
            return Snapshot(
                plan_id,
                plan.name,
                plan.draft_rev,
                copy.deepcopy(scenario),
                plan.draft_json is not None,
            )

    def headline(self, scenario: dict[str, Any]) -> tuple[Headline | None, str | None]:
        """The headline numbers of a scenario (from the cache when nothing changed), or why it
        cannot be projected."""
        try:
            parsed = Scenario.model_validate(scenario)
        except ValidationError as err:
            return None, "; ".join(f"{e['path']}: {e['message']}" for e in _errors(err))
        try:
            body, _ = cached_projection(self.cache, parsed)
        except HTTPException as err:
            detail = err.detail
            if isinstance(detail, dict):
                return None, str(detail.get("message", detail))
            if isinstance(detail, list):
                return None, "; ".join(str(d.get("msg", d)) for d in detail)
            return None, str(detail)
        return headline_from_json(body.decode()), None

    def get_summary(self, plan_id: int | None = None) -> dict[str, Any]:
        pid = self.resolve_plan(plan_id)
        snap = self.snapshot(pid)
        s = snap.scenario
        people = []
        for who in F.PEOPLE:
            p = s.get(who)
            if p:
                people.append(
                    {
                        "who": who,
                        "name": p.get("name") or who,
                        "birth_date": p.get("birth_date"),
                        "retirement_date": p.get("retirement_date"),
                        "wages_per_year": p.get("wages"),
                    }
                )
        accounts = []
        try:
            for item in Scenario.model_validate(s).accounts:
                a = item.account
                accounts.append(
                    {
                        "id": a.id,
                        "name": a.name or a.id,
                        "kind": F.KIND_LABELS.get(a.kind, a.kind),
                        "owner": a.owner,
                        "balance": str(a.total),
                    }
                )
        except ValidationError:
            accounts = [
                {"id": i["account"]["id"], "name": i["account"].get("name", "")}
                for i in s.get("accounts", [])
            ]
        head, error = self.headline(s)
        with self.sessions() as db:
            plans = [
                {"id": i, "name": n}
                for i, n in db.execute(
                    select(Plan.id, Plan.name)
                    .where(Plan.archived.is_(False))
                    .order_by(Plan.updated_at.desc(), Plan.id.desc())
                )
            ]
        return {
            "plan": {
                "id": pid,
                "name": snap.name,
                "draft_rev": snap.rev,
                "unsaved_changes": snap.has_draft,
            },
            "plans": plans,
            "start_year": s.get("start_year"),
            "end_year": s.get("end_year"),
            "people": people,
            "accounts": accounts,
            "spending_per_year": (s.get("spending") or {}).get("annual"),
            "headline": headline_values(head),
            "projection_error": error,
        }

    def get_inputs(self, plan_id: int | None = None, path: str | None = None) -> Any:
        """The plan's inputs, or the part at `path` (`spending`, `accounts`, `accounts.roth-ira`,
        `taxpayer.social_security`). Without a path: the top-level sections."""
        snap = self.snapshot(self.resolve_plan(plan_id))
        if not path:
            return {"sections": sorted(snap.scenario), "plan_id": snap.plan_id}
        node: Any = snap.scenario
        for part in path.split("."):
            if isinstance(node, list):
                hit = [
                    i
                    for i in node
                    if isinstance(i, dict)
                    and (i.get("account", {}).get("id") == part or i.get("id") == part)
                ]
                if hit:
                    node = hit[0]
                elif part.isdigit() and int(part) < len(node):
                    node = node[int(part)]
                else:
                    raise NotFound(f"Nothing at {path!r}: no item {part!r}.")
            elif isinstance(node, dict) and part in node:
                node = node[part]
            else:
                keys = ", ".join(node) if isinstance(node, dict) else ""
                raise NotFound(f"Nothing at {path!r}: no {part!r}. Available: {keys}")
        return node

    # --- writing --------------------------------------------------------------------------------

    def _commit(
        self,
        snap: Snapshot,
        new: dict[str, Any],
        *,
        ops: list[dict[str, Any]],
        summary: str,
        deltas: dict[str, Any] | None,
    ) -> tuple[int, int | None]:
        """Store the edit as a draft revision. Returns the draft revision and, when the autosave
        setting is on, the number of the version saved with it."""
        saved: int | None = None
        with self.sessions() as db, db.begin():
            plan = db.get(Plan, snap.plan_id)
            assert plan is not None
            if plan.draft_rev != snap.rev:
                raise Conflict("The plan changed while this edit was being prepared; try again.")
            change = write_draft(db, plan, new, source="chat", ops=ops, summary=summary)
            event = None if change is None else change_event(plan, change, deltas)
            if change is not None and autosave_enabled(db):
                # The edit is confirmed (the client ran the tool), so keep a version of it too.
                # That clears the draft, so undo no longer applies: the version is the record.
                version = add_version(
                    db, plan, dump(new), note=f"Auto-saved after chat edit: {summary}"
                )
                saved = version.number
                if event is not None:
                    event["saved_version"] = saved
            rev = plan.draft_rev
        if event is not None:
            self.bus.publish("draft.changed", event)
        return rev, saved

    def edit(
        self,
        plan_id: int | None,
        op: str,
        args: dict[str, Any],
        mutate: Callable[[dict[str, Any]], Outcome],
    ) -> dict[str, Any]:
        """Apply `mutate` to a copy of the plan's scenario, validate, store it as a draft revision
        and answer with the changes and headline deltas."""
        snap = self.snapshot(self.resolve_plan(plan_id))
        new = copy.deepcopy(snap.scenario)
        try:
            outcome = mutate(new)
        except F.BadValue as err:
            raise Invalid(str(err)) from None
        try:
            Scenario.model_validate(new)
        except ValidationError as err:
            errs = _errors(err)
            raise Invalid(
                "That edit makes the plan invalid: "
                + "; ".join(f"{e['path']}: {e['message']}" for e in errs[:5]),
                errs,
            ) from None
        before, _ = self.headline(snap.scenario)
        after, error = self.headline(new)
        if before is not None and after is None and error:
            # The plan ran before this edit and cannot run with it: a misread edit, not a rule gap.
            raise Invalid(f"The engine cannot run the plan with that edit: {error}")
        deltas = deltas_between(before, after)
        ops = [{"op": op, "args": args, "changes": [c.out() for c in outcome.changes]}]
        rev, saved = self._commit(snap, new, ops=ops, summary=outcome.summary, deltas=deltas)
        out: dict[str, Any] = {
            "plan_id": snap.plan_id,
            "summary": outcome.summary,
            "changes": [c.out() for c in outcome.changes],
            "rev": rev,
            "deltas": deltas,
        }
        if saved is not None:
            out["saved_version"] = saved
            out.setdefault("notes", []).append(
                f"Autosave is on: this edit was also saved as version {saved}, so there is no"
                " draft left to undo; open the earlier version from the history to go back."
            )
        if outcome.notes:
            out["notes"] = [*outcome.notes, *out.get("notes", [])]
        if error:
            out["projection_error"] = error
        return out

    def set_parameter(self, plan_id: int | None, path: str, value: Any) -> dict[str, Any]:
        return self.edit(
            plan_id,
            "set_parameter",
            {"path": path, "value": value},
            lambda s: self._set(s, path, value),
        )

    def _set(self, s: dict[str, Any], path: str, value: Any) -> Outcome:
        param = F.ALLOWED.get(path)
        if param is None:
            raise F.BadValue(
                f"{path!r} cannot be set from chat. Settable: " + ", ".join(sorted(F.ALLOWED))
            )
        parent: Any = s
        keys = path.split(".")
        for k in keys[:-1]:
            parent = parent.get(k) if isinstance(parent, dict) else None
            if parent is None:
                raise F.BadValue(f"There is nothing to set at {path!r}: {k!r} is not in the plan.")
        before = parent.get(keys[-1])
        new = F.parse_value(param, value, before)
        parent[keys[-1]] = new
        label = F.label_for(path, s)
        a = F.show(param.kind, new, param.unit)
        return Outcome(
            [Change(path, label, F.show(param.kind, before, param.unit), a)],
            f"set {label} to {a}",
        )

    def apply_op(self, s: dict[str, Any], op: dict[str, Any]) -> Outcome:
        """Apply one edit operation to the scenario dict `s` (a copy): the same operations the
        write tools take, as `{"op": "set_parameter" | "add_account" | "update_account", ...}`."""
        name = op.get("op")
        args = {k: v for k, v in op.items() if k != "op"}
        try:
            if name == "set_parameter":
                return self._set(s, args["path"], args.get("value"))
            if name == "add_account":
                return self._add_account(s, args)
            if name == "update_account":
                return self._update_account(s, args.pop("account_id"), args)
        except KeyError as err:
            raise F.BadValue(f"{name} needs {err.args[0]!r}") from None
        raise F.BadValue(
            f"unknown operation {name!r}; use set_parameter, add_account or update_account"
        )

    def apply_ops(self, s: dict[str, Any], ops: list[dict[str, Any]]) -> Outcome:
        outcomes = [self.apply_op(s, op) for op in ops]
        return Outcome(
            [c for o in outcomes for c in o.changes],
            "; ".join(o.summary for o in outcomes),
            sorted({n for o in outcomes for n in o.notes}),
        )

    def add_account(self, plan_id: int | None, **spec: Any) -> dict[str, Any]:
        def mutate(s: dict[str, Any]) -> Outcome:
            return self._add_account(s, spec)

        return self.edit(plan_id, "add_account", spec, mutate)

    def _add_account(self, s: dict[str, Any], spec: dict[str, Any]) -> Outcome:
        kind = spec.get("kind")
        if kind not in ACCOUNT_KINDS:
            raise F.BadValue("kind is one of: " + ", ".join(ACCOUNT_KINDS))
        owner = spec.get("owner", "taxpayer")
        if owner not in F.PEOPLE or (owner == "spouse" and not s.get("spouse")):
            raise F.BadValue("owner is taxpayer, or spouse when the plan has one")
        balance = F.parse_money(spec.get("balance", 0))
        if balance < 0:
            raise F.BadValue("balance cannot be negative")
        label = F.KIND_LABELS[kind]
        name = str(spec.get("name") or "").strip() or f"{label}"
        taken = {i["account"]["id"] for i in s.get("accounts", [])}
        base = _slug(name)
        account_id, n = base, 1
        while account_id in taken:
            n += 1
            account_id = f"{base}-{n}"
        notes: list[str] = []
        acct: dict[str, Any] = {"kind": kind, "id": account_id, "name": name, "owner": owner}
        if kind in ("cash", "hsa", "traditional_ira"):
            acct["balance"] = str(balance)
        elif kind == "taxable":
            basis = (
                F.parse_money(spec["cost_basis"]) if spec.get("cost_basis") is not None else balance
            )
            acct.update(balance=str(balance), cost_basis=str(basis))
            if spec.get("cost_basis") is None:
                notes.append(
                    "Cost basis not given: assumed equal to the balance"
                    f" ({F.show('money', balance)}), so no taxable gain yet."
                )
        elif kind == "roth_ira":
            basis = (
                F.parse_money(spec["contributions_basis"])
                if spec.get("contributions_basis") is not None
                else balance
            )
            year = F.parse_int(spec.get("first_contribution_year", s["start_year"]))
            acct.update(
                contributions=str(basis),
                earnings=str(balance - basis),
                first_contribution_year=year,
            )
            if spec.get("contributions_basis") is None:
                notes.append(
                    f"Treated the whole {F.show('money', balance)} as contributions (basis),"
                    f" with the first contribution in {year}. Give contributions_basis and"
                    " first_contribution_year if that is not right."
                )
        else:  # employer_plan
            acct.update(
                plan_type=spec.get("plan_type", "401k"),
                employer=str(spec.get("employer", "")),
                pre_tax=str(balance),
            )
            notes.append(
                "The whole balance is pre-tax; update the account to split out Roth money."
            )
        item: dict[str, Any] = {"account": acct}
        if kind != "cash":
            mix = _mix(spec["asset_mix"]) if spec.get("asset_mix") else dict(DEFAULT_MIX)
            item["asset_mix"] = mix
            if not spec.get("asset_mix"):
                notes.append(f"Asset mix not given: used {_mix_text(mix)}.")
        changes = [
            Change(
                f"accounts[{account_id}]",
                f"New account: {name}",
                "not in plan",
                f"{label}, {F.show('money', balance)}",
            )
        ]
        named = "" if name == label else f' named "{name}"'
        summary = f"added {_article(label)} {label}{named}, {F.show('money', balance)}"
        if spec.get("contribution_per_year") is not None:
            per_year = F.parse_money(spec["contribution_per_year"])
            key = "employee_deferral" if kind == "employer_plan" else "amount"
            item["contributions"] = {key: str(per_year)}
            changes.append(
                Change(
                    f"accounts[{account_id}].contributions.{key}",
                    f"{name}: contribution",
                    "none",
                    F.show("money", per_year, "per year"),
                )
            )
            summary += f", contributing {F.show('money', per_year, 'per year')}"
            notes.append(
                "A contribution amount without a period is read as per year, in today's dollars"
                " (rising with inflation while working; the yearly limits still apply)."
            )
        s.setdefault("accounts", []).append(item)
        return Outcome(changes, summary, notes)

    def update_account(
        self, plan_id: int | None, account_id: str, **fields_: Any
    ) -> dict[str, Any]:
        def mutate(s: dict[str, Any]) -> Outcome:
            return self._update_account(s, account_id, fields_)

        return self.edit(plan_id, "update_account", {"account_id": account_id, **fields_}, mutate)

    # `balance` is the one total for most kinds; for the two that hold sub-balances it means this.
    _BALANCE_FIELD: ClassVar[dict[str, str]] = {
        "employer_plan": "pre_tax",
        "roth_ira": "contributions",
    }
    _BALANCE_LABEL: ClassVar[dict[str, str]] = {
        "employer_plan": "pre-tax balance",
        "roth_ira": "contributions (basis)",
    }

    def _update_account(self, s: dict[str, Any], account_id: str, f: dict[str, Any]) -> Outcome:
        item = _find(s, account_id)
        acct = item["account"]
        kind = acct["kind"]
        name = acct.get("name") or account_id
        changes: list[Change] = []
        notes: list[str] = []
        unknown = set(f) - {
            "name",
            "balance",
            "cost_basis",
            "asset_mix",
            "contribution_per_year",
            "employer_contribution_per_year",
            "after_tax_contribution_per_year",
            "extra_contribution",
            "fixed_return",
        }
        if unknown:
            raise F.BadValue("cannot update: " + ", ".join(sorted(unknown)))
        if not f:
            raise F.BadValue("nothing to update")

        def money_field(
            target: dict[str, Any], key: str, label: str, value: Any, unit: str = ""
        ) -> None:
            new = F.parse_money(value)
            if new < 0:
                raise F.BadValue(f"{label} cannot be negative")
            before = target.get(key)
            target[key] = str(new)
            changes.append(
                Change(
                    f"accounts[{account_id}].{key}",
                    f"{name}: {label}",
                    F.show("money", before, unit),
                    F.show("money", new, unit),
                )
            )

        if "name" in f:
            before = acct.get("name", "")
            acct["name"] = str(f["name"])
            changes.append(
                Change(f"accounts[{account_id}].name", f"{name}: name", before, acct["name"])
            )
        if "balance" in f:
            key = self._BALANCE_FIELD.get(kind, "balance")
            money_field(acct, key, self._BALANCE_LABEL.get(kind, "balance"), f["balance"])
        if "cost_basis" in f:
            if kind != "taxable":
                raise F.BadValue("cost_basis applies to brokerage (taxable) accounts")
            money_field(acct, "cost_basis", "cost basis", f["cost_basis"])
        if "asset_mix" in f:
            if kind == "cash":
                raise F.BadValue("a cash account has no asset mix")
            before = item.get("asset_mix")
            item["asset_mix"] = _mix(f["asset_mix"])
            changes.append(
                Change(
                    f"accounts[{account_id}].asset_mix",
                    f"{name}: asset mix",
                    _mix_text(before) if before else "none",
                    _mix_text(item["asset_mix"]),
                )
            )
        contrib_keys = {
            "contribution_per_year": "employee_deferral" if kind == "employer_plan" else "amount",
            "employer_contribution_per_year": "employer",
            "after_tax_contribution_per_year": "after_tax",
        }
        for arg, key in contrib_keys.items():
            if arg not in f:
                continue
            if arg != "contribution_per_year" and kind != "employer_plan":
                raise F.BadValue(f"{arg} applies to employer plans")
            contributions = item.setdefault("contributions", {}) or {}
            item["contributions"] = contributions
            money_field(
                contributions,
                key,
                arg.removesuffix("_per_year").replace("_", " "),
                f[arg],
                "per year",
            )
            notes.append(
                "A contribution amount without a period is read as per year, in today's dollars."
            )
        if "extra_contribution" in f:
            self._add_extra(s, item, f["extra_contribution"], changes, notes)
        if "fixed_return" in f:
            if kind == "alternative":
                raise F.BadValue("an alternative holding earns its own assumption return")
            before = item.get("return_override")
            if f["fixed_return"] is None:
                item["return_override"] = None
                after = "the asset mix"
            else:
                item["return_override"] = format(F.parse_rate(f["fixed_return"]), "f")
                after = F.show("rate", item["return_override"]) + " a year"
            changes.append(
                Change(
                    f"accounts[{account_id}].return_override",
                    f"{name}: return",
                    "the asset mix" if before is None else F.show("rate", before) + " a year",
                    after,
                )
            )
        summary = (
            "updated "
            + name
            + ": "
            + "; ".join(f"{c.label.split(': ', 1)[-1]} {c.before} to {c.after}" for c in changes)
        )
        return Outcome(changes, summary, sorted(set(notes)))

    def _add_extra(
        self,
        s: dict[str, Any],
        item: dict[str, Any],
        spec: Any,
        changes: list[Change],
        notes: list[str],
    ) -> None:
        """`extra_contribution`: {per_year, start_year?, end_year? | years?, type?}: a dated
        amount on top of the usual contributions (both end years included)."""
        if not isinstance(spec, dict) or spec.get("per_year") is None:
            raise F.BadValue(
                "extra_contribution is like {per_year: 100, start_year: 2027, years: 2}"
            )
        acct = item["account"]
        per_year = F.parse_money(spec["per_year"])
        if per_year <= 0:
            raise F.BadValue("extra_contribution per_year must be more than 0")
        start = F.parse_int(spec.get("start_year", s["start_year"]))
        if spec.get("end_year") is not None:
            end = F.parse_int(spec["end_year"])
        else:
            end = start + F.parse_int(spec.get("years", 1)) - 1
        is_plan = acct["kind"] == "employer_plan"
        kind = spec.get("type") or (
            "after_tax" if is_plan and acct.get("features", {}).get("allows_after_tax") else None
        )
        kind = kind or ("employee_deferral" if is_plan else "amount")
        allowed = ("after_tax", "employee_deferral", "employer") if is_plan else ("amount",)
        if kind not in allowed:
            raise F.BadValue(f"type for this account is one of: {', '.join(allowed)}")
        contributions = item.get("contributions") or {}
        item["contributions"] = contributions
        contributions.setdefault("extra", []).append(
            {"start_year": start, "end_year": end, kind: str(per_year), "indexed": False}
        )
        name = acct.get("name") or acct["id"]
        label = kind.replace("_", "-") if kind != "amount" else "deposit"
        years = f"{start}" if start == end else f"{start} to {end}"
        changes.append(
            Change(
                f"accounts[{acct['id']}].contributions.extra",
                f"{name}: extra {label}",
                "none",
                f"{F.show('money', per_year, 'per year')}, {years}",
            )
        )
        notes.append(
            "The extra amount is per year, not indexed, in addition to the usual contributions;"
            " the plan's rules and yearly limits still apply."
        )

    def what_if(
        self,
        plan_id: int | None = None,
        changes: Any = None,
        variants: Any = None,
        keep: Any = None,
    ) -> dict[str, Any]:
        """Run the plan and variants of it side by side without writing the draft; `keep` applies
        one variant as an ordinary, undoable edit. See `assistant.whatif`."""
        from planner_api.assistant.whatif import run_what_if

        return run_what_if(self, plan_id, changes, variants, keep)

    def undo(self, plan_id: int | None = None) -> dict[str, Any]:
        pid = self.resolve_plan(plan_id)
        with self.sessions() as db, db.begin():
            plan = db.get(Plan, pid)
            assert plan is not None
            try:
                change = undo_draft(db, plan, "chat")
            except NothingToUndo:
                raise Conflict("There is nothing to undo on this plan.") from None
            before_scenario = json.loads(change.scenario_before_json)
            after_scenario, _ = effective_scenario(plan)
            after_scenario = copy.deepcopy(after_scenario)
            rev, summary = plan.draft_rev, change.summary
            event = change_event(plan, change, None)
            changed = [c for c in diff_json(before_scenario, after_scenario)][:20]
        before, _ = self.headline(before_scenario)
        after, error = self.headline(after_scenario)
        deltas = deltas_between(before, after)
        event["deltas"] = deltas
        self.bus.publish("draft.changed", event)
        out: dict[str, Any] = {
            "plan_id": pid,
            "summary": summary,
            "changes": [
                {"field": c.path, "path": c.path, "before": c.a, "after": c.b} for c in changed
            ],
            "rev": rev,
            "deltas": deltas,
        }
        if error:
            out["projection_error"] = error
        return out


def _article(word: str) -> str:
    return "an" if word[:1].lower() in "aeiou" or word.startswith("HSA") else "a"
