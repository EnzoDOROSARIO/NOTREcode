OUGABOUGA. Council seat verdict.

pair-1: A=8.5/10 B=5/10 ship=A weaker-should-copy: KPI tiles and a usage chart under the Usage tab; full names in the account rows
pair-2: A=6.5/10 B=7/10 ship=B weaker-should-copy: B's compact cards, threshold-coloured bars and per-card enable toggle
pair-3: A=8/10 B=5.5/10 ship=A weaker-should-copy: quota bars inside each account card, not just "Signed in"
pair-4: A=4.5/10 B=8.5/10 ship=B weaker-should-copy: full-width sheet with ~15px type and roomy rows
pair-5: A=7.5/10 B=8.5/10 ship=B weaker-should-copy: B's muted add/remove tints and intraline word highlight (GitHub's saturated green rows shout)
pair-6: A=8/10 B=6.5/10 ship=A weaker-should-copy: diff starts on the first screen; wrapped code keeps its gutter

- **Broken reset durations everywhere (pairs 1–4):** "26690d 3h" / "26690d 13h" reads as a bug. An unknown or epoch reset should show "reset date unknown" or be hidden. Fix this before anything else.
- **Phone quota popover (pair-4 A):** it is a desktop popover shrunk to ~11px text, so tap targets are too small. On 390px, open it as a full-width sheet with 14–15px body text and 44px rows, and make bars thicker and coloured by threshold (green, then amber, then red).
- **Accounts page (pairs 1 and 3, B side):** the Usage tab is one thin bar in a sea of white. Add stat tiles (requests, tokens, cost) and a per-day chart or table. Show a mini quota bar plus "% left" in each list card. Stop clipping "Codex…" / "Not sig…" / "model setti…": let the status wrap under the name.
- **Desktop popover (pair-2 A):** "In use by this thread", "Working for 1 thread" and "Keeps 10%…" are separate loose lines. Fold them into one muted meta line. Tighten the spacing between cards, use a per-card enable toggle like B, and give the label row and bar the same left edge.
- **Diff polish (pairs 5 B and 6 A):** line numbers are low contrast on the dark background, so raise them one step. The teal word highlight on the removed `20` reads as blue, so use a stronger red for removed words. On the phone, the floating "Back to scenes" chip covers a hunk header. It's harness-only, but it still shows up in the screenshot.
