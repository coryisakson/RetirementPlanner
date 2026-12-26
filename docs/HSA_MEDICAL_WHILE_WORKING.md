# HSA medical spending while working

Cap on how much of the household's medical expenses an HSA pays during the owner's working years. Back to the [README](../README.md).

an HSA's contribution plan has an optional *Yearly
medical spend from this HSA while working* (`hsa_medical_while_working`, today's dollars, at
most the household's yearly out-of-pocket medical from the Health tab, summed over all HSAs: the
while-working amounts when entered by person, else the household amount, the same either/or the
projection uses).
Empty keeps the default: every HSA pays the household's medical expenses first, tax-free.
With a value (0 allowed) the HSA pays at most that much of each year's medical expenses while
its owner works; the rest is paid from income and regular funding, so the balance stays
invested (the form shows "Leave $X invested, pay medical from income"). The cap is indexed
with the spending index like the medical expenses (when spending is indexed). In the owner's
retirement year it is cut pro rata: cap = medical - (medical - cap) x share of the year
worked, so a year worked in full gets the cap and a year not worked gets none; after that the
HSA pays medical expenses as before. Simplification: "while working" follows the owner's
work years (wages and retirement date, the same share the contributions use), not the
contribution's own end year or its *while working* setting. Several HSAs each pay up to
their own cap in account order; an HSA without a cap pays what is left. The run's trace
shows the medical total, what the HSA paid and what came from income ("plan input").
