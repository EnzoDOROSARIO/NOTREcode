OUGABOUGA

**SHOWCASE**

**A. Scores for screen A**

1. Layout 7: flow is right (tabs, then the proposal card, then items, then the sticky bar). On phone the tab row is cramped: "Suggest clean-up" is a tall box squeezed against "Review 9".
2. Density 7: the desktop diff reads well. On phone, each item wastes space with a wide left gutter for the checkbox and an Apply/Skip row under every item.
3. Type 7: the hierarchy is clear and the word highlights work. Small grey text gets cut short ("Same text as a…", "Sa…", "2026-12-07 1…").
4. States 7: the selected, applied and archived states all exist. The "Applied 1 change." line in a4 floats loose above the card. On phone, "Apply all 9" becomes the black primary button again right after one apply, which looks loud.
5. Polish 6.5: the grey card header looks heavier than the rest. The Archived tab has a search field plus a separate "Search" button. The blue "project" tag in a3 leans toward a pill look.
6. Overall: **A 7/10, reference b1 9/10**. GitHub keeps each change to one frame with one action row. A has more chrome around each item.

**B. Fixes, ranked by impact**

1. Phone tab row: turn "Suggest clean-up" into a 44 px icon-and-text button, or move it into the card header next to Skip all. Keep the Review count badge fully visible.
2. Applied row: drop the cut-off reason, or let it wrap to a second line. That leaves "✓ Applied · Archive · View in Archived". Also let the proposer line in the header wrap the timestamp onto a second line rather than cutting it off.
3. Merge diff: removed line 1 is exactly the same text as the new note. Show it once as an unchanged line marked "kept as new note", so the person isn't reading the same text twice.
4. Phone items: indent the checkbox less and give the whole row a 44 px tap area. While anything is checked, hide each item's own Apply/Skip, so there are not two ways to apply at once.
5. Archived tab: search as you type and remove the "Search" button. Show the tag as a plain 4 px label rather than a tinted tag. Rename "Unarchive" to "Restore" to match the brief. Move "Applied 1 change." into the sticky bar as a short-lived message.

**C. Ship?**

1. ⚠ Not as is. Fixes 1 and 2 block shipping: the cramped tab row on phone and the cut-off text. Fixes 3–5 can follow later.

Unverified: everything above comes from the screenshots only. I didn't run the app or measure touch targets.
