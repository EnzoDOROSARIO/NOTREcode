OUGABOUGA. Four screens looked at. Archived tab misses two fixes you said were done.

**SHOWCASE**

**A. Scores (screen A)**

1. Layout **7**: the card-and-diff structure reads well, and the sticky bar works on both widths. The desktop header row (a1) leaves a lot of empty space to the left of Suggest clean-up.
2. Density **7**: diff rows wrap cleanly. The gray header band on the card and the second line under Applied ("View in Archived") add height.
3. Type **7**: the hierarchy is clear. Reason text is light gray and low contrast. The run date truncates to "2026-12-07 1…" on desktop (a1).
4. States **6**: checked, applied and kept-as-new-note all render correctly. The Archived tab (a3) still shows "Unarchive" and "Search all notes", and its Search button looks disabled.
5. Polish **6**: on phone (a4), Apply is a bordered button but Skip is plain text. "View in Archived" is indented and doesn't line up with "✓ Applied". The kept note has no gutter mark, so its row looks unstyled next to the red removed row.
6. **Overall: A 6.5/10. GitHub reference (b1) 9/10.**

**B. Fixes, ranked by impact**

1. ⚠ Archived tab (a3): change the button to **Restore** and the placeholder to "Search archived notes". Make the Search button look enabled, or drop it and search as the person types. This is two of the round-4 claims failing.
2. ⚠ Card header: put the run metadata on its own line so the date never truncates. On phone, while a batch is checked, collapse Skip all / Apply all 9 into a text-style secondary row or a `⋯` menu, so it doesn't compete with the sticky bar.
3. ⚠ Applied row: put "✓ Applied · Archive · reason · View in Archived" on one baseline, with the link pushed to the right edge and no indent.
4. ⚠ Kept note in a merge: give it a neutral gutter mark (`=` or a faint left border) so it is clearly the surviving note, like GitHub's paired rows in b1.
5. ⚠ Phone item actions (a4): give Apply and Skip the same height (44 px) and the same button style (a 4–6 px radius), with Skip quieter only through its color. Add a "Clear" action to the sticky bar.

**C. Ship?** No. Ship once fix 1 is in. Fixes 2–5 can follow.

**FEEDBACK NEEDED**

1. Is a3 a stale capture? If it was retaken after the Restore change, the fix didn't land.
