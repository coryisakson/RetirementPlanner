# Adding a place

How to create a location profile (country, US state or city), including the AI-chat route. Back to the [README](../README.md).

A location profile is one place you might live: its local income tax, property tax, health cost,
living cost and inheritance tax (US federal tax is always computed on top). Make one **per country**,
**per US state**, or **per city only when the city levies its own income tax or its costs are quite
different**. Open *Location profiles*, then either copy a built-in, start from blank, or use
**Add a place with an AI chat**:

1. Enter the place (e.g. "Boise, Idaho"), the level, country, region and currency.
2. *Copy the prompt* (or show it and copy by hand) and paste it into any AI chat. The prompt is
   self-contained: the task, the rules, the compact schema, a worked example and your place. *Download
   the JSON schema* gives the full described schema (also checked in as
   `docs/location-profile.schema.json`; regenerate it with `scripts/export_location_schema.py` after
   a model change, a test fails when it drifts).
3. Paste the AI's reply (prose and code fences are fine) and press *Check reply*. Nothing is saved.
4. Read the report: **Fixed for you** (each repair with its JSON path), **Still unknown** (values that
   block only the runs that need them) and **Problems to fix** (the reply cannot be used until fixed).
   *Review and create* opens the editor with the repaired profile; you save it from there.

**Health estimates.** A profile's `health.estimates` (optional, one per phase: `working`,
`before_65`, `age_65_plus`) gives a sourced yearly `premium` and/or `out_of_pocket` per person, with
a `currency`, an `https://` `source`, an `as_of` date and a `note`. The Health costs form offers
"Use estimate for <place>" and fills blank boxes on click only; the projection never reads them. The
AI prompt leaves them out, so a generated profile has none. See [HEALTH_COSTS.md](HEALTH_COSTS.md).

**Safe defaults.** The prompt tells the AI never to invent a number: anything it does not know is
`{"value": null, "todo": "TODO(verify) ..."}`; optional blocks it cannot resolve (`local_tax`,
`special_regime`, `inheritance`) are null; `asset_taxes` and `living_cost` keep their defaults; a US
place uses `us_cliffs` health, a place abroad an honest unknown (`fixed_annual` with a null amount).
The check repairs a reply the same way when the AI does not: a missing `medicaid_expansion`, a value
without a source, an out-of-range or mistyped value (replaced by the null leaf), unknown keys
(dropped), an unreadable optional block (set to none or its default), and an id that is not a slug or
is already used (a numeric suffix is added).

**What unverified means.** Every value from an AI chat carries the source "Provided by AI chat
(unverified): ..." and is never stored as verified, even if the AI claims it (a `verified: true` is
reset). The model stores a date with a set value, so the date the reply was checked is stored as the
date *entered*; the source text is what says it was not checked. Replace the source with the official
page once you have read it. A null value stops only the runs that need it.
