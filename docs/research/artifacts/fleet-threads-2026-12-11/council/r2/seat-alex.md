**Pair 1 — Grouping**

- **A (product):** layout 8, density 8, type 8, states 7, polish 8; overall 8/10. Machine headers, counts, icons, and green online dot read clearly at 300 px; phone compresses titles and grouped rows lack the required second-line machine name.
- **B (reference):** layout 7, density 7, type 8, states 6, polish 9; overall 7/10. Polished dark issue list, but no machine/offline semantics for threads.

Weaker: B should copy A’s compact machine header + count and online dot. Ship **A** for the thread sidebar; B is only an aesthetic reference.

**Pair 2 — Offline**

- **A (reference):** layout 8, density 8, type 8, states 8, polish 8; overall 8/10. Machines table pairs a gray status dot with explicit “Last seen” date and “Connected.”
- **B (product):** layout 8, density 8, type 7, states 6, polish 7; overall 7/10. Desktop/phone retain offline rows and show “cachyos offline”; phone header adds count, but row titles are not clearly dimmed and “offline · now” is ambiguous.

Weaker: B should copy A’s explicit last-seen wording and clearer status-dot/date pairing; keep B’s machine header/count. Ship **B** for the intended sidebar.

Outside change: Pair 1 B is an issue-tracker screen; Pair 2 A is a Machines table. Also visible: checkmark/ellipsis row actions, Projects/VCS/Usage/Storage nav, Filters/search chrome, and “New thread.”

MEDIAN 7.5
