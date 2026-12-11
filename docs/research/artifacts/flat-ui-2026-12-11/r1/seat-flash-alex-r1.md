## Pair scores

| Pair | Side | Layout | Density | Type | States | Polish | Overall |
|---|---|---:|---:|---:|---:|---:|---:|
| 1 | **#1 Ref A** | 9.0 | 8.0 | 8.5 | 9.0 | 8.5 | **8.5** |
| 1 | **#2 S1** | 7.0 | 6.5 | 7.5 | 6.5 | 7.5 | **7.0** |
| 2 | **#3 S2** | 8.5 | 8.0 | 8.0 | 8.0 | 8.0 | **8.0** |
| 2 | **#4 Ref B** | 8.5 | 8.5 | 8.0 | 8.5 | 8.5 | **8.5** |
| 3 | **#5 Ref C** | 8.5 | 9.0 | 7.5 | 8.5 | 8.0 | **8.0** |
| 3 | **#6 S3** | 8.0 | 6.5 | 8.0 | 7.0 | 7.5 | **7.5** |

Standalone OURS scores: **S4 #7 = 7.5**, **S5 #8 = 6.5**, **S6 #9 = 7.0**.

## Remaining gaps for every OURS image

### S1 / #2 — Ask card
- **Duplicate question heading** (thread header and card heading). Copy #1: one dialog heading, then rows immediately. Remove the in-card heading or demote it to 12px muted; set card padding to 16px, not 20px.
- **Radio rows are too tall and have no selected/hover state.** Copy #1’s workspace picker: 34–36px rows, 8px vertical padding, 3px-radius filled selected row, check at the right.
- **Primary “Answer” is a flat gray button.** Copy #1’s inverse-filled primary: 32px high, 4px radius, black fill / white label in light, inverse in dark; disabled = opacity .45, not the same gray.

### S2 / #3 — Workstreams list
- **Toolbar is still boxy**: segmented view control plus four outlined filters. Copy #4: one selected tab as a 2px-radius filled chip, other filters as text + chevron, one search field; 28–30px control height.
- **Chips/metadata do not sit in consistent columns.** Copy #4: 20px-high, 2px-radius chips at 10–11px; fixed trailing metadata column; dates 11px muted, right-aligned on an 8px grid.
- **Group headers are loose and “Highlighting” reads as a stray subtitle.** Copy #4 table headers: 11px uppercase muted, 28–32px header row, full-width 1px hairline; move or remove the stray subtitle.

### S3 / #6 — UI kit overview
- **Density is too low**; sections and rows breathe too much. Copy #5: 28–30px rows, 12px/16px type, 8px vertical gaps, 16px section gaps.
- **Sidebar/search selection still reads as a filled box.** Copy #5’s narrow pane: 32px rows, 3px-radius subtle fill or a 2px left accent; search at 32px with 3px corners.
- **Grid rhythm is inconsistent** and “examples” repeats under every item. Copy #4: fixed column tracks, right-aligned muted 11px counts or 2px-radius chips; hairline above each section.

### S4 / #7 — Dark thread
- **Ask rows still need the selected-row treatment.** Copy #1: 3px-radius selected fill, 34px row height, check/radio alignment; 8px vertical padding.
- **“Answer” is not the inverse primary.** Copy #1’s Start thread button: 4px radius, inverse fill in dark (white fill / black text), disabled only by opacity.
- **Context/composer still reads as stacked bordered boxes.** Copy #2/#4 hairline sections: 32px section headers, full-width 1px hairlines, plain rows with 2px chips; composer should be one surface with a top hairline, not another 4px outlined card.

### S5 / #8 — Ask on 390px
- **Sticky “All turns” bar overlaps the card content.** Not a radius issue: give the sticky layer an opaque surface, 6px max radius, 8px shadow, and a top offset below the 56px app bar; never let it sit transparent over the card.
- **Mobile context rows are still outlined accordion boxes.** Copy #4: convert “Working” and “Questions” to hairline-divided rows, 32px headers, no frame; only chips at 2px.
- **Touch targets and primary hierarchy are weak.** Copy #1: 44px action height, 4px radius, inverse-filled Answer; radio rows at least 56px high with 20px radios.

### S6 / #9 — Workstreams on 390px
- **Titles truncate far too aggressively** (“A minima…”, “Sticky scr…”). Copy #4’s table discipline on mobile: title `flex:1; min-width:0`, allow two lines, move id/date to a second line or a 48px right column; 13px title, 11px meta.
- **Toolbar search collapses to “Fi”.** Copy #4: use one full-width search row or icon-only filter; selected filter as a 2px chip; drop the 3-up segmented group at phone width; 32px controls.
- **Chips and group headers need tighter alignment.** Copy #4/#5: 20px chips, 2px radius, 10–11px; 11px uppercase group headers at 32px with a hairline; dates right-aligned in a fixed 48px column.

## Ship decisions
- **Pair 1:** Ship **#1 Ref A** as-is for the pattern; S1 only after copying selected-row and inverse-primary states.
- **Pair 2:** Ship **S2 / #3** as the product screen; #4 remains the tighter chip/table benchmark.
- **Pair 3:** Ship **S3 / #6** for this index page; #5 wins on density and should be copied for row rhythm.

## Outside this change
- S2/S6: the “Highlighting” subtitle looks like a stale filter/query label, not a corner/frame issue.
- S5: the sticky “All turns” overlap and truncated top tab are responsive sticky-offset problems, not radius.
- S4: clipped sidebar labels (“VCS gr…”) and the clipped thread tab title are pre-existing truncation issues.
- S6: mobile toolbar/search collapse and aggressive row truncation are responsive layout problems more than corner/frame problems.
- Across screens: some icon-only controls and small touch targets need separate accessibility review.

MEDIAN 7.25