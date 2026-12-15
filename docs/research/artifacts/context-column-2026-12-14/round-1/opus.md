## 1. Products to study

- **Linear's issue sidebar.** It shows properties as one quiet line each, and it doesn't render a property that has no value; you add one with a small "+". It's the best model for a calm column.
- **GitHub's PR sidebar and checks box.** It shows reviewers, checks and linked issues, and the checks box collapses to a single line like "✓ 12 · ✗ 1". Copy that rollup and leave out the clutter.
- **VS Code / JetBrains tool-window strip.** This is the standard pattern for an icon strip with badges, a peek on hover and a pin on click.
- **Devin's progress panel.** It shows the plan with the current step highlighted, beside a live agent conversation.

## 2. Cards, top to bottom

1. **Needs you** (review, approvals, open questions). Collapsed: "2 approvals · 1 question". Expanded: one row per item, with a link that jumps to its turn in the conversation. This is the only card allowed to use an accent color.
2. **Plan.** Collapsed: "Step 3/7 · Wiring auth". Expanded: the checklist, with done steps folded.
3. **Running** (helper agents, background commands and dev servers in one card). Collapsed: "2 agents · 1 cmd · :5173". Expanded: one row per item with state, elapsed time and last line, and the server URL as a link.
4. **Changes** (files touched and revisions to land). Collapsed: "8 files +120 −40 · 2 revs". Expanded: the file tree and the revisions.
5. **Linked work** (ticket, PR with CI, backlog item, work stream). Collapsed: "LIN-42 · PR #311 ✓". Expanded: titles, checks rollup and a breadcrumb up to the work stream.
6. **Where** (machine and folder). It's static, so it goes near the bottom.

**What goes elsewhere:**
- **Usage and quota:** context fill becomes a thin meter by the message box. Cost, account and quota go to an app-level status bar, because they belong to the account, not the conversation.
- **Memory notes:** show a small inline chip in the conversation ("saved to memory"), plus a global memory view. At most, add a footer line like "3 notes saved".

## 3. Rules

- **Empty states:** don't render an empty card. Put one "+ Link" control in the column header for adding a ticket or PR.
- **Ordering:** keep a fixed order. Never reorder by activity; badges show what changed.
- **Live updates:** update text in place and use tabular numbers for timers. Rows have a fixed height, and the last line is truncated to one line. Finished items stay for about 60 seconds, then fold into "3 done".
- **Density:** one line collapsed, at most about 6 rows expanded, scrolling inside the card. Each card's height is reserved before its data loads.
- **Icon strip:** icons keep fixed slots in the same order as the cards. Use a dot or count badge only for "Needs you" and failures.
- **Hover cards:** open after about 300 ms and reuse the same expanded component. Clicking pins the column open.
- **Phone:** the strip becomes a bottom tab row and each card opens as a sheet.

## 4. One unexpected idea

Sync the column to where the person has scrolled. When they scroll back in the conversation, the column shows the state at that moment: plan step, running jobs, changed files and CI. A subtle "Viewing 14:02 · back to live" bar shows they're in the past. Hovering a card row also highlights the turn that created it. The column then works as a timeline you can scrub and becomes the conversation's index, not a second copy of it. Add a small "since you last looked" marker on rows that changed while the person was away, so they can catch up in seconds.
