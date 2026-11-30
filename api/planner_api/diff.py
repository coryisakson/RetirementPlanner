"""Field-level differences between two scenario JSON documents.

Paths use dots for objects and brackets for lists. A list whose items all carry an id (accounts,
keyed by `account.id`) is matched by id, so removing the first account shows as one removal and
not as every later account changing; other lists are matched by position.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel

ChangeKind = Literal["added", "removed", "changed"]


class FieldChange(BaseModel):
    path: str
    kind: ChangeKind
    a: Any = None
    b: Any = None


def _item_id(item: Any) -> str | None:
    if not isinstance(item, dict):
        return None
    if isinstance(item.get("id"), str):
        return str(item["id"])
    inner = item.get("account")
    if isinstance(inner, dict) and isinstance(inner.get("id"), str):
        return str(inner["id"])
    return None


def _keyed(items: list[Any]) -> dict[str, Any] | None:
    ids = [_item_id(i) for i in items]
    if any(i is None for i in ids) or len(set(ids)) != len(ids):
        return None
    return {str(k): v for k, v in zip(ids, items, strict=True)}


def _join(prefix: str, key: str) -> str:
    return f"{prefix}.{key}" if prefix else key


def diff_json(a: Any, b: Any, path: str = "") -> list[FieldChange]:
    if isinstance(a, dict) and isinstance(b, dict):
        out: list[FieldChange] = []
        for key in list(a) + [k for k in b if k not in a]:
            p = _join(path, str(key))
            if key not in b:
                out.append(FieldChange(path=p, kind="removed", a=a[key]))
            elif key not in a:
                out.append(FieldChange(path=p, kind="added", b=b[key]))
            else:
                out.extend(diff_json(a[key], b[key], p))
        return out
    if isinstance(a, list) and isinstance(b, list):
        ka, kb = _keyed(a), _keyed(b)
        if ka is not None and kb is not None and (a or b):
            out = []
            for key in list(ka) + [k for k in kb if k not in ka]:
                p = f"{path}[{key}]"
                if key not in kb:
                    out.append(FieldChange(path=p, kind="removed", a=ka[key]))
                elif key not in ka:
                    out.append(FieldChange(path=p, kind="added", b=kb[key]))
                else:
                    out.extend(diff_json(ka[key], kb[key], p))
            return out
        out = []
        for i in range(max(len(a), len(b))):
            p = f"{path}[{i}]"
            if i >= len(b):
                out.append(FieldChange(path=p, kind="removed", a=a[i]))
            elif i >= len(a):
                out.append(FieldChange(path=p, kind="added", b=b[i]))
            else:
                out.extend(diff_json(a[i], b[i], p))
        return out
    if a == b and type(a) is type(b):
        return []
    return [FieldChange(path=path, kind="changed", a=a, b=b)]
