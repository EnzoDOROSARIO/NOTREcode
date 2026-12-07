OUGABOUGA

**SHOWCASE**

A. Scores, screen A

1. Layout 7/10. The structure works: tabs, then the batch card, then a reason and diff for each item. On desktop the batch header still wraps the time "11:44" onto its own line (a1).
2. Density 7/10. Gaps are tighter than before. The count is shown three times: the "10" tab badge, "10 changes to review." and "10 to review" (a4).
3. Type 7/10. The hierarchy is clean, with good weight on the Merge/Archive labels. The "to Archived" and "kept as the new note" labels are faint, close to the contrast limit.
4. States 8/10. Selected, applied, archived and the sticky selection bar are all covered. "View in Archived" looks like plain text, not an action (a1).
5. Polish 6.5/10. On phone the checkbox sits indented past the card's content edge (a2/a4). Archived search has a separate grey "Search" button that looks disabled, and its field is shorter than "Search settings" (a3). The grey fill on the card header is heavy.
6. Overall: A **7/10** vs reference B **9/10**. B wins because it has a single card edge, a full-width diff and one obvious action row.

B. Fixes, ranked by impact

1. Archived tab (a3): drop the "Search" button and filter as the person types. Use the same 36 px field with a search icon as "Search settings".
2. Count (a4): delete the "10 changes to review." status line when it is idle. The tab badge and the card's "N to review · M done" are enough.
3. Phone checkbox column (a2/a4): line the checkbox up with the card's 16 px padding, matching the diff's left edge. Keep the 44 px hit area by padding the label, not by indenting the box.
4. Status line (a1): make "View in Archived" look like a link (accent colour, underline on hover). Separate it from "Suggest clean-up" so the row doesn't read as two toolbars.
5. Batch header: keep the date and time on one line ("2026-12-07 11:44" with `white-space: nowrap`, or drop the year). Lighten the header fill to a hairline bottom border, as in B.

C. Ship? **Not as is.** Fixes 1–3 are small, so it can ship one round after those. 4–5 can follow.

⚠ These scores come only from the static images. I didn't check behaviour, focus order or contrast values.
