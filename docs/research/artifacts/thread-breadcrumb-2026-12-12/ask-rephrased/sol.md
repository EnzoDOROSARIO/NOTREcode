OUGABOUGA

## SHOWCASE

### 1. Three products worth borrowing from

1. **Linear** for parent and sub-issue navigation. Copy the immediate parent as a direct link. Add a chevron beside it that opens the parent’s child list, with the current thread marked and siblings one selection away. Skip the full ancestry trail and issue metadata.
2. **GitHub** for linked work. Copy the way an issue’s Development section makes associated PRs directly navigable. Use type icons and recognizable IDs like `ENG-42` and `#218`. Give backlog items and workstreams their own icons and short names. Skip PR status, avatars, and review counts in the header.
3. **VS Code Remote** for machine identity. Copy the persistent connection indicator with a short host name. Keep `Local` or `worker-03` visible and put the full machine name behind it. Skip connection-management commands.

### 2. Build the row, then shrink it

1. **Desktop.** Use `[Parent ▾] [Thread title] [ENG-42] [#218] [+2] [worker-03] [Actions]`. Root threads omit the parent control. Use 4–6 px radii. Keep existing controls at the trailing edge.
2. **Truncation and overflow.** Ellipsize names while keeping IDs whole. Move references into `+N` as space runs out. Keep the parent chevron and machine visible. Show full labels on hover and keyboard focus.
3. **390 px phone.** Use `[Thread title] [Context ▾] [worker-03] [Actions]`. Context contains the parent, siblings, and linked work in that order. Give controls 44 px touch targets and let the title take the remaining width.
4. **Keyboard and navigation.** Use real links for destinations and buttons for disclosures. Enter opens links in the current tab. Escape closes disclosures and returns focus to their trigger. Browser Back returns to the previous thread or view.

### 3. One extra idea

1. **Return to the spawn point.** Add a parent-menu action that opens the parent at the exact message that spawned this thread. When a parent launched several agents, that jump recovers the original assignment without a transcript hunt.

⚠ The layout is a design proposal. Fit at 390 px and keyboard behavior are unverified.
