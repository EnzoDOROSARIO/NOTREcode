Pair 1

- A (reference): layout 9, density 9, type 8, states 8, polish 9; overall 8.6. Clear grouped bands and counts.
- B (thread sidebar): layout 8, density 8, type 7, states 8, polish 7; overall 8.0. Machine headers/counts read well on desktop; phone truncates “All …” and crowds the dot/count.
- Weaker B should copy A’s full-width header tint, heavier header label, count alignment, and steadier row baseline spacing; on phone, collapse the rail or shorten filters to avoid truncation. Ship B after fixes; A is not the thread sidebar.
- Outside change: left nav, search/filter controls, New thread, project sublabels, row check/ellipsis actions, issue-status grouping in A.

Pair 2

- A (thread sidebar): layout 8, density 7, type 7, states 8, polish 7; overall 7.5. Desktop offline header + row label works; phone shows “Idle” instead of machine grouping and dimming is weak.
- B (reference): layout 8, density 7, type 8, states 9, polish 8; overall 8.0. Status dot plus “Connected”/last-seen is scannable, but it is a table, not thread context.
- Weaker A should copy B’s consistent dot+label status column, aligned right, and use gray dot + “offline · last seen …” on both header and phone; restore machine headers on phone and dim offline rows more. Ship A after the phone/state fix; B is an admin table.
- Outside change: Machines title, filter chips, address/version columns, table header, connected status.

MEDIAN 7.75
