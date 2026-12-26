"""Run a projection as it was before health premiums were charged to cash (schema 26).

Tests whose pinned numbers changed only because of the new premium charge keep their old
expectations under `premiums_excluded()` and pin the new numbers outside it: the difference is
then exactly the charge. In-process only (a process pool does not see the patch)."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from unittest.mock import patch

from planner_engine.cliffs.premiums import HealthCharge


@contextmanager
def premiums_excluded() -> Iterator[None]:
    with patch("planner_engine.step.health_charge", lambda cliffs: (HealthCharge(), None)):
        yield
