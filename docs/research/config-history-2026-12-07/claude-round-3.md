OUGABOUGA

**SHOWCASE**

A. Scores, screen A

1. Layout **7/10**: the fixed right column works, and "Reverted 12:30" and "Now 500" line up with Revert. In a1, the `artifacts.retentionDays` row drops its layer badge to its own line, so row heights jump.
2. Density **6/10**: on desktop, each change takes about 87 px. The references use one line per change. On phone (a2), the layer badge always takes its own line and the meta line orphans "person", so rows run 4–5 lines.
3. Type **7/10**: the mono key, the red struck old value → green new value, and italic "not set" read well. The muted meta line has a clear hierarchy.
4. States **7.5/10**: the status line starts with a check. Reverted and moved-on rows are clear, the key filter has a clear button, and the selected chip is tinted. The top row is a revert that still offers Revert without saying what that would bring back.
5. Polish **7/10**: radii are small and borders quiet. There is a dead gap of about 40 px between the divider and the key filter. The subtitle is helper text.

Overall: **A 7/10**, b1 8/10, b2 8/10. The references win on one line per change. A wins on before/after values and actions.

B. Fixes, ranked by impact

1. Row head: keep the layer badge inline with the key and truncate the key with an ellipsis. On phone, move the layer into the meta line (`12:30 · installation · web-dev · person`) so a row is 3 lines.
2. Meta line: no line break inside a segment. Show `web-dev (person)` as one unit so "person" is never orphaned (a2, first row).
3. Delete the subtitle "Every settings change and who made it, with Revert." Your no-helper-text rule covers it.
4. Cut the gap between the divider and "Filter by setting key" to 12–16 px. This is the screen's own layout, not the app header.
5. On a revert row, show the value Revert would bring back, e.g. a `title`/aria label "Revert to 45", so it's clear Revert can be pressed again.

C. Ship? Not quite as is. Fix 1 removes a visible layout break in a1, so ship after fix 1 (with 2 if cheap). Fixes 3–5 can follow.

⚠ These scores come only from the screenshots. I didn't open the running app.

**FEEDBACK NEEDED**

1. On phone, should the layer move into the meta line (fix 1), or stay as a badge on the key line with the key truncated?
