**Scores — Screen A**

| Layout | Density | Type | States | Polish |  Overall |
| ------ | ------: | ---: | -----: | -----: | -------: |
| 7      |       7 |    6 |      7 |      7 | **7/10** |

Vs. b1/b2 refs (~8–9/10): Screen A is clearer and richer, but less native/compact; hierarchy and mobile ergonomics are weaker.

**Top fixes**

1. **Mobile filter + touch targets** — At 390 px, layer buttons wrap “thread” onto its own line, and Revert/buttons look under 44 px. Make one horizontally scrollable or balanced segmented row; set 44 px min height on phone. Where: History filter row + row actions.
2. **Show actor type** — “web-dev” doesn’t reveal person vs agent vs import. Add an icon/short label next to the actor in each row. Where: row metadata.
3. **Clarify before/after** — Value chips are small and unlabeled. Use explicit “Before → After” or aligned monospace columns, keeping “not set” italic. Where: row value line.
4. **Revert safety/state** — Revert is immediate-looking; add confirmation and a clearer disabled “Reverted” state. Where: row action / reverted row.
5. **Date grouping** — Only “TODAY” appears; for “every change ever,” group by full date and show full dates on older entries. Where: History list separators.

**Ship as is?** No. It’s close after fixes 1–3; mobile filters and actor provenance are the blockers.
