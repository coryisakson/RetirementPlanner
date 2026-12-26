# TASK: fix number inputs (RetirementPlanner web)

Branch `cc/number-inputs`. Headless. Scope: `web/src` and `docs/` only. No push/deploy.
User bug: deleting the value in a number field (e.g. retirement age) writes 0, and the next typing shows a leading zero ("065"). It happens on most numeric inputs. Root cause is controlled inputs doing Number("") -> 0 (verify).
Fix ALL numeric inputs (~78 `type="number"` sites, plus FormFields wrappers and any decimal/money inputs with the same behaviour, including the wizard) through ONE shared NumberInput component:
- Keeps the raw typed text while focused; the box can be empty while editing; never injects 0 or a fallback (also not `|| 1`, `|| 400`) mid-typing.
- Commits parsed numbers to the model as the user types; partial input ("", "-", "1.") commits nothing misleading.
- On blur with empty: nullable fields commit null (blank); required fields restore the previous value. Never silently turn blank into 0.
- Blur normalises leading zeros ("007" -> "7"). A deliberately typed 0 stays 0.
- External value changes (undo, load, preset) update the box.
- Preserve min/max/step, existing clamping (apply on blur, not mid-typing, so typing "65" with min 50 works), validation messages, ids, labels, aria, and the existing value types (number vs decimal string).
- Derived fields (e.g. retirement age -> retirement date in ScenarioForm) must not produce a nonsense date while the box is empty or partial (e.g. typing "6" on the way to "65").
Tests: component tests for each rule, plus a regression test for retirement age: clear, type 65, shows "65". Grep afterwards: no raw type="number" left outside the component (add a test enforcing it). Never weaken assertions.
Gate: `make check` exit 0 (no tail/head). Commit; clean tree. Short report listing any input you left alone and why.
