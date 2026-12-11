Read-only council seat. I’m scoring the visible pixels, not the intent. Outside-change items are noted separately and not used as in-scope gaps.

## Pair scores

| Pair | Side | Layout | Density | Type | States | Polish | Overall |
|---|---|---:|---:|---:|---:|---:|---:|
| 1 | REF A — DSH Start thread | 9.0 | 8.5 | 9.0 | 9.0 | 9.0 | **8.9** |
| 1 | OURS S1 — Ask card, light | 8.5 | 8.0 | 8.2 | 8.0 | 7.9 | **8.1** |
| 2 | REF B — DSH Capabilities | 9.2 | 9.0 | 8.8 | 8.8 | 9.0 | **9.0** |
| 2 | OURS S2 — Workstreams, light | 8.4 | 8.5 | 8.2 | 8.0 | 8.1 | **8.2** |
| 3 | REF C — DSH jj panel | 9.0 | 9.4 | 8.4 | 8.5 | 8.8 | **8.8** |
| 3 | OURS S3 — UI kit index | 8.0 | 8.2 | 8.3 | 8.1 | 8.4 | **8.2** |

Ship sides:
- Pair 1: **REF A** — clearer selected-row and primary-action model; S1 is close but still looks like a softened card.
- Pair 2: **OURS S2** — for this grouped Workstreams surface it is shippable; REF B is cleaner as a pure table, but S2 fits the content.
- Pair 3: **REF C** — S3 is flat and clean, but the two-column index loses section context on the right and is less authoritative than REF C.

## S4, S5, S6

| OURS | Overall |
|---|---:|
| S4 — thread screen, dark, 1280 | **8.0** |
| S5 — Ask card, 390 phone | **7.7** |
| S6 — Workstreams, 390 phone | **7.2** |

## Remaining gaps for every OURS image

### OURS S1 — Ask card, light
1. **Outer surface still reads ~8 px rounded card.** Copy REF A’s single-surface discipline: 6 px max on the Ask surface, one 1 px hairline border, no nested rounded container; keep 4 px only on the input/buttons. Where: the card edge around the question/options/actions.
2. **Selection state is only a hollow 16 px radio.** Copy REF A’s selected row: full-row neutral fill, no inner box, 32–36 px row height, right-aligned check. Where: the three option rows.
3. **Answer has no primary hierarchy.** Copy REF A’s footer: secondary “Skip” outline; “Answer” inverse-filled primary after selection, disabled/quiet before selection. Where: bottom-right action row.

### OURS S2 — Workstreams, light
1. **Toolbar/filter row still has chunky control grouping.** Copy REF B’s flat filter/tab language: plain segments with selected fill only, no track; 4 px radius, 28 px control height, single hairline under the toolbar. Where: the icon segmented control and filter row.
2. **Right-side columns float rather than align.** Copy REF B’s fixed-column rhythm: title flexes, category ~90 px, badge ~48 px, date ~56 px, all right-aligned with 12 px gaps. Where: every workstream row.
3. **Group headers are too row-like.** Copy REF B/C hierarchy: 11–12 px/600 muted group labels, muted count, 20–24 px top spacing, one hairline weight only. Where: Queued / In progress / Built / Landed / Closed.

### OURS S3 — UI kit index
1. **Two-column index drops section labels in the right column.** Copy REF B’s full-width section/header rows: each section label should span both columns before splitting rows into two columns, or repeat the label in the right column. Where: main index from “Actions” through “Overlays”.
2. **Left nav groups do not separate from items.** Copy REF C’s compact section hierarchy: 11 px/600 muted group labels, 24–28 px row rhythm, 8 px indent for item rows; keep selected “Overview” as a 3 px-radius filled row. Where: sidebar Tokens / Actions / Display / Forms / Overlays.
3. **Counts need a tighter numeric column.** Copy REF B/C’s right-aligned numeric treatment: fixed ~72 px count column, tabular numerals, 30–32 px row height, one hairline; add a neutral hover fill. Where: “N examples” column.

### OURS S4 — thread screen, dark, 1280
1. **Ask and composer surfaces still use too much rounded-card language.** Copy REF A’s 4–6 px surface radius and single hairline; make the working row a 3 px hairline row, not a rounded card. Where: Ask card, working status block, composer container.
2. **Answer/radio states are not strong enough.** Copy REF A: selected option gets full-row fill and right check; Answer becomes inverse primary after selection, disabled/quiet before. Where: Ask card options and bottom action row.
3. **Dark secondary text is too low-contrast.** Copy REF B/C’s muted hierarchy, adjusted for dark: secondary text around `#a3a3a3`, section labels 11 px/600 with slight letter-spacing, descriptions at 12/16. Where: option descriptions, “running”, Context labels, composer meta.

### OURS S5 — Ask card, 390 phone
1. **Ask card still shows an ~8 px rounded border.** Copy REF A’s surface rule: 6 px max, one 1 px hairline, 12 px inner padding; keep buttons/input at 4 px. Where: the phone Ask card edge.
2. **Skip and Answer are visually identical outlines.** Copy REF A’s footer state model: secondary Skip, inverse primary Answer after selection; disabled Answer before selection. Where: bottom button row.
3. **Option text rhythm is tight for mobile.** Copy REF A’s row rhythm: 14/20 labels, 12/16 descriptions, 12 px vertical padding, 18 px radio, minimum 44 px row target. Where: the three radio rows.

### OURS S6 — Workstreams, 390 phone
1. **Filter row is cramped; search collapses to “Fil”.** Copy REF B’s filter pattern: search/filter field on its own full-width line, 44 px height, 4 px radius; move view segments to plain 32–36 px icon buttons or overflow. Where: header filter row.
2. **Titles truncate to 6–10 characters because desktop right-side metadata is retained.** Copy REF B’s row composition: title on first line, 11 px metadata on second line; hide/move ID and date on mobile, allow title two lines. Where: every workstream row.
3. **Category/metadata hierarchy disappears on mobile.** Copy REF B/C’s small chips: 11 px, 2 px radius, neutral fill, placed under the title or in a second line; group labels 11 px/600 muted with one hairline. Where: row trailing area and Queued/In progress/Landed/Closed headers.

## Outside this change
- Duplicate **“Working for Ns”** line vs the working card’s own “Working Ns” timer — S4; belongs to another change.
- Phone floating **turn-filter bar** (“All turns” + up/down/filter) in S5 — outside.
- Preexisting thread chrome/global controls: tab-title truncation, share/running controls, avatars, sidebar rail, footer — not this flatness pass.
- If the floating right-edge control in S4 is the same turn/filter control as the phone one, treat that as outside too.

MEDIAN 8.05