OUGABOUGA

**SHOWCASE**

A. Scores, screen A

1. Layout 7/10. The card, the diff blocks and the sticky bar read clearly. On desktop, "Suggest clean-up" sits alone on the right with empty space to its left (a1).
2. Density 7/10. The phone fits about 1.5 items. The "to Archived" label column takes width from the note text.
3. Type 7/10. Hierarchy is good: the kind chip, then the reason, then the body. The proposer meta breaks "2026-12-07 / 11:35" across two lines (a1, a4).
4. States 5/10. The counts don't update after an apply, Shorten shows no result, and the decided row isn't visible in a4 (see B).
5. Polish 7/10. Radii and borders match the scale. The Archived search input and its "Search" button are different heights (a3).
6. Overall: A 6.5/10, reference b1 9/10.

B. Fixes, ranked by impact

1. Stale counts (a4). After one apply, the tab still shows "Review 2" and the button still says "Apply all 2". Both should come from the pending count only, so 1. Right now it looks like nothing happened.
2. Shorten has no result row (a1, a4). It shows only the red "−" block marked "to Archived", so nobody can see what the new note will say. Add a green "+" row with the shortened text, like b1 does. Rewrite needs the same check.
3. Applied feedback is hidden (a4). The folded "✓ … · View in Archived" row is below the fold, and "Applied 1 change." sits in small grey text next to the button. Either scroll the new row into view or put the message where the item was, with "View in Archived".
4. Layout shift on check. Per-item Apply and Skip show when an item is unchecked (a4) and disappear when it's checked (a1), so the row jumps. Either keep them always or always reserve their space.
5. Archived tab (a3). Make the "Search" button the same height as the input. Drop either the "project" chip or the "project scope" text, since they say the same thing. Add a count to the Archived tab like Review's.
6. Phone (a2). "Apply 1 selected" nearly touches its own edges, so give it 12 px side padding. ⚠ I can't tell from the image whether the checkbox hit area is 44 px.
7. Ship as is? No. Fixes 1 and 2 block release because they break trust. Fixes 3 to 6 are polish.

**FEEDBACK NEEDED**

1. In the a4 capture, was the applied item a third proposal? If so, the "2" counts are correct and fix B1 doesn't apply.
