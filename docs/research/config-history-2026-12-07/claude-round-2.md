OUGABOUGA

**SHOWCASE**

**A. Scores (screen A)**

1. Layout **7/10**: the row grid works (key and layer, then before → after, then meta, with the action on the right). There is a dead gap of about 40 px between the app divider and the key filter.
2. Density **6/10**: on desktop a row takes 3 lines, which is fine. On phone it takes 4–5 lines, because the layer chip and the person label each get their own line.
3. Type **7/10**: the monospace keys and values, the struck-through old value and the italic "not set" all read well. The meta line is weak next to the mono key.
4. States **7/10**: "Now 500", "Reverted 12:12" and the reverted-by meta are all clear. The status sentence ("Removed … again.") floats above TODAY with no anchor. In a3, the first Revert looks hovered or pressed with nothing to explain it.
5. Polish **6/10**: the person label has a border, so it looks like a button and competes with Revert. It also uses a second badge style next to the filled layer chip. The black "All" chip is the heaviest thing on the page. The key filter's focus ring in a3 is a thick double blue.

**Overall: 7/10.** The references (b1 and b2) are about 8.5 on density and quietness: one line per item, time on the right, the action only on hover. Screen A has to carry more data (layer, before → after, who), so 7 is fair.

**B. Fixes, ranked by impact**

1. **Phone row** (a2): put the layer chip on the key line. Merge who made the change into the meta line: `12:12 · web-dev · person`. A row goes from 5 lines to 3.
2. **Person label**: make it plain muted text, or a filled chip in the same style as the layer chip. Drop the border so it stops looking clickable.
3. **Layer filter**: make it a segmented control with one quiet border, the selected segment tinted and not black. On phone, keep the 44 px height but shrink the side padding so "installation" doesn't dominate.
4. **Status sentence**: tie it to the row it describes (a highlight on that row, or a toast). Alternatively, put it inside the list header next to TODAY.
5. **Spacing**: cut the gap between the divider and the filter to 12–16 px. Use a single 2 px focus ring on the key filter.

**C. Ship?**

1. ⚠ Desktop: ships as is. It works and the scale is right (small radii, quiet borders).
2. ⚠ Phone: not as is. Fixes 1 and 2 are small but needed, because each row takes most of a screen on a 390 px phone.

These are judged from the screenshots only. I didn't run the app.
