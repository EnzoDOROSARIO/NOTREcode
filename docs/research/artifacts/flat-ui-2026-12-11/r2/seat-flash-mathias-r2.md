## Pair scores

| Pair | Side | Layout | Density | Type | States | Polish | Overall |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | REF A | 9.2 | 8.6 | 9.0 | 9.0 | 9.1 | **9.0** |
| 1 | OURS S1 | 8.5 | 8.2 | 8.3 | 8.0 | 8.3 | **8.3** |
| 2 | REF B | 9.3 | 9.1 | 9.0 | 8.8 | 9.2 | **9.1** |
| 2 | OURS S2 | 8.6 | 8.6 | 8.3 | 8.2 | 8.5 | **8.5** |
| 3 | REF C | 8.8 | 9.2 | 8.4 | 8.4 | 8.6 | **8.7** |
| 3 | OURS S3 | 8.6 | 8.2 | 8.4 | 8.3 | 8.4 | **8.4** |

**Ship:** pair 1 — REF A’s pattern; OURS S1 is close but still missing the row/primary states. Pair 2 — OURS S2; take REF B’s chip and column discipline. Pair 3 — OURS S3; it is the right flatter UI-kit index, with REF C as the density reference.

## Standalone scores

| Side | Overall |
|---|---:|
| OURS S4 | **8.1** |
| OURS S5 | **7.9** |
| OURS S6 | **7.4** |

S1–S4 clear the 8 bar. S5 is borderline; S6 is below it, mostly because of mobile list compression.

## OURS gaps and what to copy

### OURS S1 — Ask card, light
1. **Ask surface still reads as a rounded bordered box.** Set the inline surface radius to `4px` (`6px` absolute max as `radius.surface`), keep `1px border.hairline`, no shadow; rows should be the only internal divisions. Copy REF A’s single-surface popover/rows.
2. **Radio rows have no visible target/selected state.** Make each row `3px` radius with `surface.hover` and `surface.selected`; radio `16px`; description `12px text.muted`; selected row gets a right-side check. Copy REF A’s selected workspace row.
3. **Answer vs Skip hierarchy is flat.** Answer should be quiet/disabled until a choice or typed answer, then become the inverse primary: `4px` radius, `32–36px` height, filled `action.primary` with inverse text. Copy REF A’s Cancel/Start-thread footer hierarchy.

### OURS S2 — Workstreams list, light
1. **“Needs you 2” is still a pill/circle badge.** Use `radius.badge=2px`, `11px` text, `4–6px` horizontal padding. Copy REF B’s small chips.
2. **Right-side metadata drifts row to row.** Use fixed grid columns, e.g. `16px status / 72px id / 1fr title / 120px tag / 56px date`; `40px` row height; dates right-aligned. Copy REF B’s table/row alignment.
3. **Group headers are visually heavier than the row system.** Keep group labels `12px medium text.muted`, `16px` chevron, one `border.hairline` above each group, count as plain `11px` muted text. Copy REF B’s quiet section rhythm.

### OURS S3 — UI kit index, light
1. **Column hairlines split at the center gutter.** Hairlines should run as one row rule across both columns, `40px` row height, then the count right-aligned within each column. Copy REF B’s full-width row rule.
2. **Two-column reading order zigzags under section headings.** Use a single logical grid/table per section, or add clear column headers; section headings should span both columns and counts should sit on a fixed right edge. Copy REF B’s table structure.
3. **Sidebar active/search chrome is still slightly boxy.** Keep the sidebar on page ground, but make the active row a `2px` fill with `8px` vertical padding, and the search input `4px` radius. Copy REF C’s plain, dense sidebar row treatment.

### OURS S4 — Thread, dark, 1280
1. **Sidebar “1” count is still a circular/pill badge.** Re-render as a `2px` badge, `10–11px` text, `4px` horizontal padding, using `surface.subtle`/`text.muted`. Copy REF C’s tiny 2px chips.
2. **Ask card corner/radius is still visibly larger than the flat system.** Cap the card at `4–6px`, keep `1px border.hairline`, and tighten card padding to `12–14px`; no shadow. Copy REF A’s surface geometry.
3. **Action hierarchy is still flat.** Answer and Skip are both quiet outlines; make Answer inverse primary only after selection/typing. Also demote context actions like “See all questions” and “Open in editor” from bordered buttons to borderless row actions or `2px` chips. Copy REF A for primary action, REF C for row actions.

### OURS S5 — Ask card, 390 phone
1. **Card still has the larger rounded outer frame.** Use `4px` radius on the inline card (`6px` max only if it must be a popover token), `border.hairline`, and `12px` inner padding. Copy REF A’s low-radius surface.
2. **No visible selected/hover row state or Answer promotion.** Option rows should be `3px` rows with selected fill and right check; after choice/typed answer, Answer becomes inverse primary. Copy REF A’s selected row plus primary footer.
3. **Footer controls have equal visual weight and tall one-line field.** Reduce the field/button height to `32–36px`, keep Skip tertiary, and let Answer own the primary state. Copy REF A’s footer proportion.

### OURS S6 — Workstreams, 390 phone
1. **Toolbar clips the filter field (“Fil”).** Make search full-width under the title, or collapse it to an icon-only filter at `32px` height. Copy REF B’s simple search/header row or REF C’s icon-only sidebar control.
2. **Titles truncate to unreadable fragments.** At this width drop the ID column from the row; keep `16px` status + `1fr` title + `44px` date, `12px` title type, optional two-line title. Copy REF C’s dense title-first row.
3. **Rows are too tall for mobile list scanning.** Use `32px` rows, `4px` vertical padding, one `border.hairline`, group headers `28px`. Copy REF C’s dense row rhythm.

## Outside this change
- Duplicate “Working for Ns” line above the Working card (visible S4, and S5 has the same relationship) — belongs to another change.
- Phone floating turn-filter bar (“All turns” + chevrons) overlaying S5 — belongs to another change.

MEDIAN 8.2