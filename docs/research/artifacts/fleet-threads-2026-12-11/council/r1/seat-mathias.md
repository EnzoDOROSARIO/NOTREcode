**Pair 1 — grouping**

- **A:** Layout 8, density 8, type 8, states 6, polish 8 — overall **7.6**. Strong dark hierarchy, clear status-group headers/counts; but no machine grouping.
- **B:** Layout 8, density 7, type 7, states 8, polish 7 — overall **7.4**. Machine headers/counts and monitor icons read clearly; rows are cramped, heavily truncated, and rely on the header instead of repeating the machine name.
- **Copy:** B should copy A’s header hierarchy: a small status glyph/dot before the group label, clearer separation between label and count, and slightly taller rows.
- **Ship:** **B** — it implements machine grouping and works at both widths.

**Pair 2 — offline state**

- **A:** Layout 8, density 8, type 7, states 7, polish 7 — overall **7.4**. Dimmed rows and “cachyos offline” on the second line are good; the machine header lacks offline/last-seen, and “Idle” grouping is ambiguous.
- **B:** Layout 8, density 8, type 8, states 8, polish 8 — overall **8.0**. Clear grey/green status dots, “Connected,” and last-seen date are very legible.
- **Copy:** A should copy B’s status dot plus a compact “offline · 4m ago” in the machine/header, keeping the dimmed rows.
- **Ship:** **A** — B is a machines inventory, not a thread sidebar; A needs only the status treatment fix.

**Outside the change:** P1-A is an issue list with app nav/status groups/IDs; P1-B includes search, filters, project/owner metadata, checks/ellipsis. P2-A adds the sidebar rail, search/filter, “Idle” grouping, owner/project metadata. P2-B is a full machine table with filters, tags, addresses, versions, and last-seen.

MEDIAN 7.4
