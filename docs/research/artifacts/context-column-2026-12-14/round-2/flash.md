[0m
> build · deepseek-v4.1-flash-free
OUGABOUGA.

**SHOWCASE**

1. Changes, ranked by impact
1. Per-card scroll at ~6 rows is a trap inside a resizable column. Nested scrolling on trackpad and phone is the worst part. One column scroll, or cap rows and expand with “+N more”. Never two scroll areas under one cursor.
2. Drag-below-min collapsing mid-drag breaks the handle: it vanishes under the finger. Collapse on release, with hysteresis (collapse <220 px, re-expand only past ~250 px). Keep remembered width separate from collapsed state.
3. “Needs you” treats approval, question and waiting review as equal rows. Rank by blocking: approval and question above review. Cap at 3 rows plus “+N”, and put the count in the header so it matches the collapsed badge.
4. Hover float will flicker: pointer enters the 40 px strip, float appears beside it, the diagonal path crosses the gap, hover drops. Add a hover bridge/gap tolerance, and do not let the float capture the pointer unless deliberately entered. Escape needs focus handling; hover should not steal focus.
5. Pin does two jobs. Pin means restore last width. “On that card” is meaningless with fixed order. Clicking an icon should expand the column and scroll that card into view, not select it.
6. Per-row “since you last looked” dots are noise, and “looked” is undefined. Use one column-level unread marker; rows get a quiet tint until the card is opened. Looked = card visible and window focused, not app open.
7. The 60 s fold runs while the person is away, hiding exactly what the dot promised. Fold only when visible and idle; otherwise keep a “2 finished” line.
8. Live time must tick coarsely (10–30 s, “4m”), not every second. Fixed row height needs stable truncation plus full text on hover, or rows jump.
9. Three sections in “Running” will hit 6 rows fast. Keep one card, but type the rows (agent/command/server). Servers last, with copy/open URL. Or move servers into “Where”: they are endpoints, not work in flight.

2. Drop / insist
Drop: per-card scroll, per-row dots, second-level timers, dev servers as a separate card. Insist: fixed order, one accent for Needs you, no empty cards, 240–520 px remembered, the same component floating, state-only rows that never repeat conversation content, usage out of the column.

3. Strip detail
Mostly right. Add: icon labels appear with the float, not before. Phone sheet: half-height detent, Needs you first, drag to full height. Appearing cards push the column; animate only on user action.

4. Score
7.5/10. Bones are right. Scroll, collapse-drag, hover gap and the unread model cost the 2.5.
