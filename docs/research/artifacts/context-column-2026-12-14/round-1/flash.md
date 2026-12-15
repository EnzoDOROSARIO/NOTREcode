[0m
> build · deepseek-v4.1-flash-free
OUGABOUGA

**SHOWCASE**

**1. Products worth stealing from**
1. Linear — issue detail right rail: fixed property rows, peek-on-hover, never reflows. Closest to "calm stacked facts".
2. GitHub PR page — sidebar that merges checks, reviewers, linked issues into one glanceable block, each row a link-out.
3. VS Code — secondary sidebar + activity bar: resizable, drag, collapse to icon strip, hover peek. Exactly the shell behavior asked for.
4. JetBrains tool windows — docked, pinnable, state remembered per project; badge only when action needed.

**2. Cards: in, out, order**
1. Needs you — approvals, review waiting, open agent questions. Top, only when non-empty, badge count.
2. Plan — current step one line, "3/7", tap to expand list.
3. Running work — helper agents + background commands merged: name, live time, state dot, last line.
4. Linked work — ticket, PR + CI, backlog, parent stream as rows in one card. No separate cards.
5. Where it runs — machine, folder, files touched, dev servers/URLs. Merge existing two cards into one.

Out: token/cost/context/account/model → one footer line, not a card. Memory notes → inline "saved to memory" chip in the transcript, not column. Files touched alone → folded into card 5.

Collapsed = icon + state dot + count only. Expanded = max 5 one-line rows, truncate, no per-row icons.

**3. Rules**
1. Empty = card gone. Never placeholder, never "no items".
2. Order fixed by category. Never reorder by recency — kills muscle memory.
3. Live updates swap text in place inside reserved slots. Fixed row heights, fixed card heights. No reflow, no jump.
4. Density: one line per row, 12–13px, one number per card max.
5. Strip icons mirror expanded order exactly. Badge only when actionable.
6. Hover peek ~150ms delay, floats over content, never shifts layout; click pins open.
7. Resize with min/max clamp, remembered per device; below threshold auto-collapse to strip.
8. Phone: strip only, peek becomes tap-to-sheet.

**4. Idea not thought of**
Column self-manages: stays collapsed while agent works clean, auto-opens the "Needs you" card the moment agent blocks or asks — then re-collapses when resolved. Add "changed since you last looked" ticks, so returning from phone shows what moved, not everything.

**FEEDBACK NEEDED**
1. Should auto-open on block be opt-out or default on?
