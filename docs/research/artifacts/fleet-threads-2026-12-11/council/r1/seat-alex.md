Pair 1 — grouping  
A (p1-a): layout 8, density 7, type 8, states 5, polish 9. Polished issue list, but no thread rows or machine grouping, so the requested header/second-line machine name is absent.  
B (p1-b desktop/phone): layout 7, density 8, type 7, states 8, polish 7. Monitor-icon machine headers with counts/chevrons are visible; rows are compact; phone adds actions. Ship B. Weaker A should copy B’s collapsible machine header: monitor icon + machine name + count pill, plus second-line machine name when ungrouped.

Pair 2 — offline  
A (p2-a desktop/phone): layout 7, density 8, type 7, states 7, polish 7. Offline rows are dimmed and say “cachyos offline,” but no machine-header last-answered duration is visible.  
B (p2-b): layout 8, density 6, type 8, states 8, polish 9. Clear green/gray status dot and explicit last-seen date, but it is a machines table, not a thread list. Ship A for thread context. A should copy B’s gray dot plus explicit last-seen value beside “offline”; B could copy A’s dimming and word label.

Outside change:

- p1-a: entire issue tracker UI.
- p1-b: search/filter controls, New thread, project/owner/timestamps, check/ellipsis actions, app nav.
- p2-a: “Idle” status grouping, search/filters, New thread, project/owner/timestamps, check/ellipsis, app nav.
- p2-b: whole Machines admin table — filters, addresses, versions, tags, SSH/expiry, last-seen columns.

Overall developer-tool sidebar scores: Pair 1 B = 7; Pair 2 A = 7.

MEDIAN 7
