**Screen A scores**

- Layout: **7/10** — clear modal/nav/filter hierarchy; content column feels cramped.
- Density: **5/10** — only 4 rows visible on desktop; references b1/b2 are far more compact.
- Type: **6/10** — key/value emphasis works, but metadata wraps and sits small/low-contrast.
- States: **7/10** — layer filter, `Reverted <time>`, and `Now <value>` exist; mobile confirmation is missing and the right column is inconsistent.
- Polish: **6/10** — quiet borders and small radii are right, but wrapping/alignment still look unfinished.
- **Overall: 6/10** next to the VS Code references.

**Top fixes, ranked**

1. **History rows:** enforce the true 3-line row. Keep `layer · time · how by who` on one line; reserve a fixed right column so “reverted by web-dev (person)” does not drop to a fourth line. Fix in every row, desktop and phone.
2. **Mobile touch targets:** make layer chips and Revert at least **44 px** tall/wide on phone; keep visual radius 4–6 px, not pill-shaped. Fix filter chips and row action.
3. **Right column consistency:** align `Revert`, `Reverted <time>`, and `Now <value>` to the exact same right edge and vertical anchor. On phone, `Reverted 12:35:56` does not reliably share the Revert edge.
4. **Revert feedback:** the desktop inline banner “Removed backlog.leaseMinutes from the installation again.” is verbose, shifts the list, and is absent on phone. Use a compact toast/aria-live message plus row-level state; keep it consistent across breakpoints.
5. **Density/type:** reduce row vertical padding now that rows should be 3 lines; slightly raise metadata contrast. This would move A closer to the dense tool-list feel of b1/b2.

**Ship as is?** No. Fix the 3-line row contract, mobile 44 px targets, and right-column alignment first.
