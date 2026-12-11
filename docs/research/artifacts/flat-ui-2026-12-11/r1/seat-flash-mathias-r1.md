## Pair scores

| Pair | Side | Layout | Density | Type | States | Polish | Overall |
|---|---|---:|---:|---:|---:|---:|---:|
| 1 | REF A #1 | 9.0 | 9.0 | 8.5 | 8.5 | 9.0 | **9.0** |
| 1 | OURS S1 #2 | 8.0 | 7.5 | 8.0 | 7.5 | 8.0 | **8.0** |
| 2 | OURS S2 #3 | 8.5 | 8.5 | 8.0 | 8.0 | 8.5 | **8.5** |
| 2 | REF B #4 | 9.0 | 9.0 | 9.0 | 8.5 | 9.0 | **9.0** |
| 3 | REF C #5 | 9.0 | 9.5 | 8.0 | 8.5 | 8.5 | **9.0** |
| 3 | OURS S3 #6 | 8.0 | 7.5 | 8.0 | 7.0 | 7.5 | **7.5** |

**Ship:** Pair 1 — REF A. Pair 2 — OURS S2, using REF B only as the alignment/chip-discipline target. Pair 3 — REF C’s row treatment; OURS S3 is too airy and floaty.

## Standalone OURS scores

- **S4 #7:** **8.0/10** — Much flatter, active thread row works, context hairlines work; still a few boxed rows and density is loose.
- **S5 #8:** **6.5/10** — Ask card itself is one surface, but mobile has remaining bordered sections and a serious overlay collision.
- **S6 #9:** **6.0/10** — Flatter list achieved, but mobile row layout destroys titles and the toolbar is cramped.

## Biggest remaining gaps and what to copy

### OURS S1 #2 — Ask card, light, 1280
1. **Duplicate title hierarchy.** Thread header says “Ask · Which retry…” and the card repeats the full question. Copy REF A: one surface title; demote the thread header to an 11px muted “Ask · running” meta line.
2. **Option rows are too tall/airy.** Copy REF A’s plain-row density: radio row `min-height: 40px`, `padding: 8px 12px`, description `12px/16px`, 4px gap under the label.
3. **Textarea/footer stack still has two hairline bands.** Copy REF A’s one-surface footer: keep one outer card border, one footer hairline, borderless textarea, footer padding `8px 12px`, buttons `32px` high with 4px radius.

### OURS S2 #3 — Workstreams, light, 1280
1. **Toolbar still reads as rounded outlined boxes.** Copy REF B: toolbar controls `32px` high, `3px` radius, 1px `border-subtle`; prefer borderless text/select controls separated by hairlines over segmented/filter boxes.
2. **Right-side metadata and badges drift.** Copy REF B’s fixed-column discipline: right metadata column `96px`, `12px` muted; chips `20px` high, `3px` radius, horizontal padding `6px`.
3. **Too many badge treatments.** Copy REF B: one badge role using `bg.subtle` + `border.subtle`, radius `3px`; reserve color for status dots, not whole labels.

### OURS S3 #6 — UI kit overview, light, 1280
1. **Main component grid floats with no row hairlines.** Copy REF B/C: component rows `40–44px` with `border-bottom: 1px solid var(--border-subtle)`; example count as `12px` muted, aligned under the name.
2. **Sidebar nav is still too airy.** Copy REF C: nav rows `28–32px`, `6px 8px` padding, `12px` labels, active fill full-bleed and radius `0`.
3. **Three-column rhythm goes ragged by section.** Copy REF B: fixed 3-column grid with full-width section-header rows, consistent baseline, and max `24px` column gap.

### OURS S4 #7 — Thread, dark, 1280
1. **“Working” is still a bordered box.** Copy REF C: full-width `36px` row, chevron left, `border-bottom: 1px solid var(--border-subtle)`, no radius; “Open in Runs” as an inline muted link.
2. **Sidebar active thread row is filled but still inset/rounded.** Copy REF C: full-bleed fill, no radius, `32px` height, left status dot, truncated title, count right.
3. **Question and composer controls are over-padded.** Copy REF B/C density: option row `40px`, description `12px/16px`, card padding `12px`, composer controls `32px` high with `4px` radius.

### OURS S5 #8 — Ask card, mobile, 390
1. **“Working” and “Questions · 1 waiting” are still outlined cards below the Ask card.** Copy REF C/B: remove borders/radius from section rows; section header `36px` with bottom hairline, question row `44px`, avatar left.
2. **Textarea/footer still has doubled separation.** Copy REF A: borderless textarea, one footer hairline, `8px 12px` footer padding, `32px` buttons with `8px` gap.
3. **Radio rows remain too tall for phone.** Copy REF B: `40–44px` rows, `12px/16px` descriptions, 4px label-description gap, `16px` radio target.

### OURS S6 #9 — Workstreams, mobile, 390
1. **Titles truncate to “A minima…”, “Sticky scr…”, etc.** Copy REF B’s responsive table logic: mobile row becomes two lines — title full width at `14px`, metadata at `12px` muted below; hide `#`/date/status columns under `480px`.
2. **Toolbar is cramped; search shows “Fi”.** Copy REF B: search collapses to a `32px` icon button or moves to a full-width field below the title; view/filter controls become `32px` icon buttons with `8px` gaps.
3. **Badges consume title width.** Copy REF B chips: `20px` high, `3px` radius, `6px` horizontal padding; move “You”/“SS” to the second metadata line or hide nonessential badges on mobile.

## Outside this change
- S1: repeated question in header and card is content hierarchy, not radius/frame treatment.
- S2: “Highlighting” subtitle and icon-only refresh/view toolbar are unrelated control/copy issues.
- S4: unlabeled left icon rail and dark-mode disabled-button contrast are pre-existing chrome/state issues.
- S5: the floating “All turns” filter bar over the card is a thread-chrome/mobile layout bug, not caused by the flattening change.
- S6: aggressive mobile column priority and toolbar collapse are responsive-layout issues outside corner/radius work.

MEDIAN 7.75