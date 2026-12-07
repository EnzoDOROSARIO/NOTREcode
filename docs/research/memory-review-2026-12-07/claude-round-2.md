OUGABOUGA

**SHOWCASE**

**A. Scores (screen A)**

1. Layout **6**. The structure is right: tabs, then the batch card, then items. Settings chrome (Search settings, Modified, divider) and the loose "Applied 1 change." line push the first item down. On the 390 px phone the first diff starts around y=665.
2. Density **5**. Big gaps sit between status, "Suggest clean-up" and the card. Checkboxes waste about 36 px of indent on phone. Only about 1.5 items fit per screen.
3. Type **7**. The hierarchy is clean and the diff text reads well. The card meta wraps on desktop ("2026-12-07 / 11:12"), and "Applied" is grey with no weight.
4. States **6**. The folded row isn't one line: "View in Archived" drops to a second line and doesn't look like a link. There's no visible selected state or "Apply N selected" bar in any capture. There's no undo after Apply.
5. Polish **6**. Radii and borders follow the scale and nothing looks like a pill. But the a3 `project` badge is blue (not neutral) and repeats "project scope". The a3 Search button looks disabled. The folded row's badge doesn't line up with the open items' badges (x 47 vs 99 on phone).
6. **Overall 6/10** next to GitHub's **9/10**. The reference is tighter: one framed box, a labelled diff, and actions joined to the change.

**B. Fixes, by impact**

1. Fold decided items to a true single row: `✓ Archive · reason · View in Archived →`, starting at the same left edge as the open items. Add an "Undo" link to the "Applied 1 change." status line and move that line into the card header.
2. Pin the selection action bar: "N selected · Apply · Skip" sticks to the bottom of the card when anything is checked (44 px on phone). Make "Apply all N" secondary, so a bulk change isn't the heaviest control.
3. Phone density: hide Search settings and Modified while on the Review tab. Put "Suggest clean-up" on the tabs row. Shrink the checkbox column to 20 px and give it a 44 px hit area.
4. Archived tab (a3): make the scope badge neutral and drop the repeated "project scope" text. Make Search look enabled. Move Memory enabled and Config out from under the archive list, either above the tabs or into a Settings section.
5. Card header: `white-space: nowrap` on the time, or put the date on its own line. For merges, label each removed line with its source note (e.g. "Note 2") so the person can see which note survives.

**C. Ship?** Not as is. Fixes 1 and 4 are about a day of work, then ship. 2, 3 and 5 can follow.
