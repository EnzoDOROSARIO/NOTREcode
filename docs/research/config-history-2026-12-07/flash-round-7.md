Scores for screen A (`a1–a3`; ignoring surrounding “Search settings / Modified” chrome): **Layout 8/10 · Density 7/10 · Type 8/10 · States 7/10 · Polish 7/10**. **Overall: 7.5/10 next to `b1`/`b2`** — clearer and more explicit than the VS Code references, but looser and less consistent in its row/state alignment.

Top fixes, ranked:

1. **`a2` first row:** “backlog.leaseMinutes” and “reverted” wrap, orphaning “reverted” on line 2. Keep key+verb on one non-wrapping header line — reduce header type slightly or give the header full row width above the right slot — without cutting the key.
2. **`a2` second row / right column:** “Reverted 13:03:08” sits on the value line, crowding “installation,” and `a1`/`a3` show “Reverted”/“Now” in muted grey. Reserve one fixed, top-aligned right column for Revert / Reverted / Now and render all three in full ink.
3. **`a2` status line:** the “✓ Reverted backlog.leaseMinutes to not set (installation).” line is missing on phone. Show the same status line after the chips, as in `a1`.
4. **`a2` Revert touch target:** the outlined Revert button looks under 44 px tall. Set a 44 px minimum height on phone while preserving the right-column width.
5. **`a3` filtered state:** keep “installation” quiet text visible only when the layer filter is All; when a specific layer chip is selected, hide it and ensure the selected chip keeps its tint.

**Ship as is? No.** Fix 1–3 first; the screen is close but the mobile header/status inconsistencies are visible.
