OUGABOUGA

**SHOWCASE**

**A. Scores (screen A)**

1. Layout **6**. Review flow reads top to bottom. But Memory enabled and Config sit under the Archived list (a3), so page settings get mixed into a tab. "Suggest clean-up" sits between the status line and the work.
2. Density **6**. The desktop card is fine. On phone, each item is about 150 px, so you see about 1.5 items per screen.
3. Type **7**. The hierarchy is clean. Weak spots: "change(s)", machine-style meta (`clean · web-dev`), and the timestamp wraps at 1280 px (a1).
4. States **5**. An applied row fades to grey "Applied" text with no undo and no link to Archived (a4). Skipped, empty and error states are not shown. Rewrite and shorten are not shown either.
5. Polish **5**. The archived note has a duplicate `project` `project` tag (a3). Op badges use different colours (Archive amber, Merge grey). Too many solid black buttons compete. The search field and its Search button differ in height.

**Overall: A 5.5/10, reference (b1) 8.5/10.** GitHub has one quiet card, word-level diff highlights, and a secondary per-item action plus an explicit batch path.

**B. Fixes, ranked by impact**

1. **"Several" is missing.** Items offer only Apply one or Apply all. Add a checkbox per item and an **Apply selected (n)** button in the group header (a1/a2 header row).
2. **Applied/skipped rows.** Collapse each to one line: `Archived · Undo · View in Archived`, so the restore path shows at the moment of action (a4). Change copy to "3 changes to review" and "1 change applied".
3. **Button weight.** Make per-item **Apply** a bordered secondary button. Keep solid black only for Apply all/selected. This matches b1's Commit vs Add-to-batch split.
4. **Archived tab (a3).**
   1. Remove the duplicate tag.
   2. Rename **Unarchive** to **Restore**.
   3. Search as you type and drop the button, or match its height.
   4. Move Memory enabled and Config out of the tab panels, above the tabs or into Notes.
5. **Diff.**
   1. Add word-level highlights for merge, rewrite and shorten.
   2. Label each `−` line with its source note (scope, date).
   3. Give all op badges one neutral style.
   4. Keep the group date on one line.

Radii (4/8) and the quiet borders already fit the brief, nothing pill-shaped. The phone buttons look like they reach 44 px, but I estimated that from the screenshots, not measured it. Same for "Skip" in a4: it's bare text, so check that its hit area is 44 px too.

**C. Ship as is?** No. Fix 1 is a missing requirement. Fix 2 hides the restore path at the moment someone applies. Ship after fixes 1–3. Fixes 4–5 can follow.

**FEEDBACK NEEDED**

1. Should "Suggest clean-up" stay on the Review tab, or move into the group header as "Refresh"?
