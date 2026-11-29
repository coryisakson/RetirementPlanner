# Tax rule tables

There is one `<year>.yaml` per tax year. The schema is the Pydantic model
`planner_engine.rules.models.TaxRules`. Validation rejects unknown keys, missing sources and malformed
values.

Every value is a leaf:

```yaml
value: 24500            # money in dollars (max 2 decimals), rates as fractions (0.0996)
source: https://...     # official page or PDF the value was read from
verified: 2026-11-29    # ISO date it was checked
indexed: true           # optional: inflation-indexed, so future-year projection scales it
note: ...               # optional
```

If a value cannot be confirmed from an official source, it stays `value: null` with
`todo: "TODO(verify) <what was checked>"`. The file still loads. Any run that needs the value fails
with `RulesBlockedError`, which lists each blocking path. See `PROVENANCE.md` for what is verified.

Load a year with `planner_engine.rules.load_rules_file(path)`. Check a run with
`check_runnable(rules, features, birth_dates)`. Project a future year with
`project_rules(rules, year, inflation)`. In the image the files are at `$RULES_DIR`
(`/app/rules`).

Golden test rule (CLAUDE.md): a change here must not change any golden test result unless that test
is updated in the same commit, with the reason.
