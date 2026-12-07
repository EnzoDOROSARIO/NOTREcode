OUGABOUGA

**SHOWCASE**

1. pair-1: A=8.5/10 B=6/10 ship=A weaker-should-copy: stat tiles, a usage-over-time chart and a per-model table under Usage
2. pair-2: A=7/10 B=7.5/10 ship=B weaker-should-copy: plan/host chips in the card header and fewer explanation lines
3. pair-3: A=8/10 B=6/10 ship=A weaker-should-copy: full-width Session and Weekly bars on each list card
4. pair-4: A=7/10 B=8.5/10 ship=B weaker-should-copy: bigger type, capitalised limit labels, more space between bars
5. pair-5: A=8/10 B=8.5/10 ship=B weaker-should-copy: muted add/remove tints and word-level change marks (B's syntax colours read well and its tints stay quiet; A's solid green blocks are loud)
6. pair-6: A=8/10 B=6.5/10 ship=A weaker-should-copy: get to the diff fast and drop the repo/PR header stack

Fixes for the weaker sides, most important first:

1. **pair-1 B, account Usage tab:** one quota card leaves about 70% of the pane empty. Add history: a usage sparkline or chart, request and token tiles, and a recent-reads table. Also widen the quota card to the column, or put cards two-up.
2. **pair-3 B, phone list:** the 40 px Weekly meter is too small to read. Give each card full-width Session and Weekly bars with "% left" right-aligned. The subtitle "model setti…" is cut off, so let it wrap or shorten it.
3. **pair-4 A / pair-2 A, popover:**
   1. Body text is about 11 px; raise it to 13 px.
   2. "weekly" is lowercase red; write it as "Weekly".
   3. The extra lines ("Uses all of Session…", "Keeps 10%…", "In use by this thread") turn the card into prose. Fold them behind one disclosure.
4. **pair-2 A, limit card:** the pink background, red border and red text all at once is heavy. Keep the red badge and the red bar, and drop the background tint to a 4–6% wash. Add plan/host chips the way B does.
5. **pair-6 A, phone diff:**
   1. The "Back to scenes" pill covers a hunk header; move it out of the way.
   2. Wrapped code lines start at column 0. Indent them under the code, and keep the +/− gutter in place.
