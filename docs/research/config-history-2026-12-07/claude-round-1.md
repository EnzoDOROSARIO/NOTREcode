OUGABOUGA

**SHOWCASE**

A. Scores for screen A

1. Layout **7/10**. The rows follow a clear key → diff → meta → Revert order. There is a dead gap of about 40 px between the header rule and the key filter. On the phone, the layer chip sits next to the key on some rows and wraps below it on others.
2. Density **7/10**. Rows are about 88 px tall. b1/b2 fit 3× more history into the same height. The empty meta line costs a row.
3. Type **7/10**. Mono keys and values read well, and the strikethrough-to-green diff is clear. The status sentence "Removed … again." is plain grey body text and looks like page copy.
4. States **6/10**. The a3 filter has a focus ring, a clear ✕ and a Revert hover. Missing: an empty state, a conflict state, any visible link between a revert and the change it undid, and a loading state.
5. Polish **6/10**. The All chip is solid black while the other chips are white, so it reads heavier than its neighbours. The two-line description breaks the "no helper text" rule. On the phone, `thread` wraps alone onto a second chip row.
6. Overall: **A 6.5/10**. b1 ~8 and b2 ~8 for a quiet timeline, but they don't show before/after values. A does more and is noisier.

B. Fixes, ranked by impact

1. **Revert conflict:** if the current value no longer equals a row's "after", show `now 500` on that row and have Revert ask to confirm. Otherwise reverting `activity.limit not set→200` silently wipes the 500.
2. **Actor type:** put a small glyph (person / agent / import) before "web-dev". Today an agent and a person look the same.
3. **Link reverts:** change the "Reverted" label on the original row to "Reverted 12:08 ↑" and link it to the revert row. Make the status line a toast or an inline row highlight, not loose text.
4. **Phone:**
   1. Make the layer filter a horizontally scrolling segmented control (one row, 44 px).
   2. Always put the layer chip on the meta line: `12:08 · installation · web-dev`.
5. **Density/polish:**
   1. Delete the description and the 40 px gap.
   2. Give the selected All chip the same filled-subtle style as the sidebar's selected item, not solid black.
   3. Show the date as well as the time on rows older than today.

C. Ship? **No.** Fix 1 changes what Revert writes, so it blocks shipping. Fixes 2–5 can follow later.

**FEEDBACK NEEDED**

1. When a newer change has landed since, should Revert still go ahead after a confirm, or be disabled with "superseded"?
