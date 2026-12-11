OUGABOUGA

**SHOWCASE**

**1. Three products**
1. Linear — issue header: breadcrumb, relation chips, linked PR/branch pills, dense 4–6 px radii. Best model for "linked references."
2. GitHub (issue + PR header) — sub-issue parent/child tree, linked PRs, "Open in Codespaces" location chip. Best model for parent/sibling + where-runs.
3. Vercel deployment header — project → deployment breadcrumb, branch, region, single row that collapses under width. Best model for overflow discipline.

**2. Copy / skip**
1. Linear: copy chip density, chip priority ordering, relation popover. Skip its two-row title/meta split.
2. GitHub: copy the sibling switcher (child dropdown with count) and a machine chip that reads as location. Skip label taxonomy and checks noise.
3. Vercel: copy the graded collapse — items vanish in fixed priority, never wrap. Skip the deploy-status theatre.

**3. Usual way, step by step**
1. Fix priority: hierarchy → siblings → links → machine. Drop from the right first.
2. One CSS grid row: `minmax(0,auto) minmax(0,1fr) auto`. Title `min-width:0`, single-line ellipsis.
3. Parent crumb = one tap target; sibling switcher = "2/5 ‹ ›" with roving tabindex and arrow keys.
4. Links render as icon+label chips; label drops before icon. Machine chip keeps icon only, tooltip on focus.
5. Overflow = one "…" Popover, keyboard reachable, never a second row.
6. Phone 390: crumb becomes back chevron, siblings become count stepper, links+machine move into one sheet. Same DOM, CSS-only reflow.
7. Verify: 320–1440 sweep, tab order, long titles, 0/1/many siblings, 0 links.

**4. Idea you would not think of**
1. Treat hierarchy as history: `⌘[` / `⌘]` walk parent and siblings, and breadcrumb crumbs are deep links — header becomes the app's URL bar, so copy-link reproduces exact position. No new UI, free keyboard navigation.

**FEEDBACK NEEDED**

Nothing else — all good.
