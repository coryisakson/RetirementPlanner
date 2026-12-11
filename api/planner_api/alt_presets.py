"""`GET /api/alt-presets`: the alternative-holding presets (the engine's `ALT_PRESETS`, the single
source of the defaults) and the tax-class labels, so the UI never repeats a default."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from planner_engine.accounts.alternatives import ALT_PRESETS, TAX_CLASS_LABELS, AltPreset

router = APIRouter(prefix="/api", tags=["alternative holdings"])


class AltPresetsOut(BaseModel):
    presets: dict[str, AltPreset]
    tax_classes: dict[str, str]
    disclaimer: str


@router.get("/alt-presets", response_model=AltPresetsOut)
def alt_presets() -> AltPresetsOut:
    return AltPresetsOut(
        presets=ALT_PRESETS,
        tax_classes=TAX_CLASS_LABELS,
        disclaimer=(
            "Values are your own estimate and every default is an assumption, not a forecast."
        ),
    )
