# Review panel, context sidebar, panel placement, thread header icons (2026-12-07)

Owner remarks of 2026-12-07 (r54): the Review panel, the context column's cards, where a panel opened from a card goes, the thread header's right edge, the status bar meters. The owner was asleep; the decisions below are the council's.

## Round 1 (neutral description, no notrecode version shown)

Prompt:

```text
Answer from knowledge only; do not run commands or edit files. Answer in at most 350 words, numbered.

Product: a desktop+phone (390px) web workbench where a person supervises coding agents. Each agent works in a "thread" that owns a working copy of a repository on some machine. The window is a dock: left sidebar, right sidebar, bottom panel, and a main area with tabs and splits.

Needs:
A. Code review of a thread's change (5-300 files). The person wants to read the diff fast, mark files done, jump between files and hunks with the keyboard, filter files, and comment on lines. Phone must work.
B. A small per-thread "context" sidebar showing where the work lives (machine, folder, branch/workspace, how many revisions are waiting to land, changed-file count) and quick actions (open folder in editor, open the review, open the revision graph). Folder names are long generated slugs and paths.
C. Several panels (revision graph, review, file tree, terminal, replay) can be opened for one thread from several places. The dock offers: left sidebar, right sidebar, bottom panel, main area as a full tab, main area as a split next to the current tab. The person must pick quickly where a panel opens without a dialog every time.
D. The thread's header bar has a free area at its right edge. Where should per-thread panel launchers live so they are discoverable but quiet?

Questions:
1. For A: which 2-4 products have the best diff review UX (be precise: what exactly to copy — tree, file headers, context folding, word diff, colours, viewed state, keys)? What to skip.
2. For B: which products' side panels to replicate (layout of rows, how to show long names/paths, actions)?
3. For C: what default click behaviour and what secondary affordance (which product does it best)? Should every launcher follow one rule?
4. For D: icon strip, overflow menu, or something else? Which product?
5. One idea we would not think of.
```

### Claude Opus 5.5 (verbatim)

OUGABOUGA

## SHOWCASE

1. **A, diff review.** Copy from 3 tools:
   1. **GitHub Files changed:** file tree with a filter box. Show the viewed state in the tree (dimmed rows plus a "12/40 viewed" counter). Ticking "Viewed" collapses the file. When the file changes again, the mark is cleared.
   2. **Gerrit / Phabricator:** keys `j/k` for files, `n/p` for hunks, `v` marks a file viewed and jumps to the next one, `c` comments, `/` filters, `?` lists the keys.
   3. **Graphite:** speed. Sticky file headers show the path (middle-truncated), +/− counts, the viewed box and a collapse toggle. "Expand 20 lines ↑↓" opens folded context.
   4. Colours: pale green and red line backgrounds, a stronger tint for changed words, syntax colouring kept.
   5. Collapse lockfiles and generated files by default.
   6. Phone: unified diff only. The tree opens as a sheet and you read one file at a time. Tapping a line number opens a comment.
   7. Skip: split view on narrow screens, a minimap, reactions, and "load diff" buttons for normal files.
2. **B, context sidebar.** Copy Linear's issue properties panel and GitHub's PR sidebar. Each row is a quiet label and a value.
   1. Long paths: keep the last segment and cut the middle, like the macOS Finder path bar (`~/dev/…/agent-web-ux-r54`). Show the folder name bold and its parent dimmed. A hover tooltip shows the full path, plus a copy icon.
   2. Counts are links: "3 waiting" opens the revision graph, "12 files" opens the review.
   3. Quick actions are hover icons on each row, plus a small action row at the bottom.
3. **C, where panels open.** Copy VS Code and JetBrains:
   1. Plain click opens the panel where that panel type was last placed, else at its default spot (terminal at the bottom, graph on the right, review as a main tab).
   2. If the panel is already open, the click focuses it instead of opening a copy.
   3. Cmd-click opens it as a split. Alt-click (or right-click, or a small chevron) opens a menu of the 5 places, with a small dock-shape icon for each, like JetBrains' "Move to". Dragging a panel onto the dock's drop zones also works.
   4. Yes: every launcher follows one rule. On phone every panel opens as a full tab.
4. **D, header launchers.** A strip of 3–4 quiet icons, like VS Code's editor title actions or Zed's. Each icon has a tooltip with its shortcut and stays highlighted while its panel is open, so a click toggles it. The rest go in a `⋯` menu. On phone the strip collapses into `⋯`.
5. **Idea you might miss:** make "changes since my last review" the default view (Gerrit's patchset compare). Agents keep editing, so a full re-read wastes time. Also send line comments to the agent as instructions, each with a "resolved by revision X" link back.

Nothing else — all good.

### GPT 6.2 Sol (verbatim)

OUGABOUGA

1. **Diff review.** Copy **GitHub PRs** for the file tree, path and unviewed filters, and per-file **Viewed** state that clears when the file changes. Keep the file path and **Viewed** in a sticky header. Copy **Gerrit** for expandable folds over unchanged lines and keyboard navigation by file and hunk. Copy **VS Code** for muted red and green line backgrounds, stronger word-level highlights, and `+`/`−` markers. Bind `j`/`k` to files and `n`/`p` to hunks outside text inputs. At 390 px, use a unified diff, a searchable file picker, and tap a line to reveal **Comment**. Skip phone split diffs and hover-only controls.

2. **Thread context.** Use **Linear**’s issue Properties layout for compact label/value rows. Show machine, folder, branch or workspace, revisions to land, and changed files. Borrow **VS Code Explorer**’s full-path tooltip and **Copy Path**. Keep the folder name visible, truncate long slugs in the middle, and reveal the full path on tap. Put **Open in Editor** on the folder row and link the two counts to the revision graph and review.

3. **Panel placement.** Give every launcher the same rule. Click focuses an existing panel for that thread or opens it where that panel type last opened. Start with files left, terminal bottom, and review, graph, and replay in main tabs. Borrow **VS Code**’s **Open to the Side** and **JetBrains**’ **Move to** menus. A chevron or context menu exposes all five destinations in one step.

4. **Header.** Follow **VS Code**’s editor title bar pattern of one frequent action beside a menu. Right-align **Review** and a labeled **Panels** dropdown. At 390 px, show **Panels** alone with **Review** first.

5. **Review while the agent works.** Pin the review to a snapshot and show a count when new hunks arrive. Opening the update keeps review progress for unchanged hunks and jumps to the first new change.

### DeepSeek 4.1 Flash (verbatim, OpenCode Go API)

1. **A:** Copy **GitHub PR “Files changed”** for sticky file headers, file tree with filter/counts, “Viewed” checkboxes that hide viewed files, expand-context, line comments, unified/side-by-side, and mobile collapse. Skip its heavy PR chrome/timeline. Copy **Reviewable** for keyboard-first review: file/hunk next-prev keys, mark-viewed key, per-file progress, filters, reviewed state; skip its dense desktop-only layout. Copy **JetBrains/VS Code diff** for word-level diff, collapse unchanged, next/previous change keys, comment gutter; skip decorations/minimap. Don’t copy Gerrit’s old UI or GitHub’s huge page.

2. **B:** Copy **Linear’s right-sidebar property rows** (quiet label/value rows, separators), **GitHub’s repo/file breadcrumb + copy path**, and **VS Code Remote Explorer** for machine/folder context. Rows: Machine, Folder, Branch/workspace, Revisions waiting (badge), Changed files. Show long paths in monospace with middle ellipsis, copy icon, full-path tooltip/tap; allow two-line wrap for folder. Actions: compact icon row (editor, review, graph) plus overflow.

3. **C:** Primary click opens each panel in its natural default: review → main tab; revision graph → split; terminal → bottom; context → right. Secondary affordance: split-button caret, Alt/Cmd-click, right-click, phone long-press; drag to dock. Best model: **VS Code** “Open to the Side”/editor-title actions. Same interaction rule for every launcher, but different per-panel defaults.

4. **D:** Use a compact icon strip for 3–4 primary panel launchers plus `...` overflow; active states, tooltips, phone collapses to one “Panels” button/bottom sheet. Copy **VS Code editor title actions with overflow**.

5. **Idea:** “Intent diff”: map every hunk to the agent tool-call/plan step that produced it, group files by agent action, and let review/replay jump from hunk to command. Review by intent, not just path.

## Decisions (council round 1, the owner asleep)

| Need                | Replicated from                                                                         | Decision                                                                                                                                                                                                                                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Review panel        | GitHub Files changed (all seats), Graphite, Gerrit keys, VS Code tints                  | Stacked files with sticky heads, compacted name-only tree with status letters, five-square diffstat on heads and the toolbar, quiet line tints with word highlights, expanders over unchanged lines (read on demand), Viewed folds and moves on, `j`/`k` files, `n`/`p` hunks, `v`, `/` filter. Split stays wide-only. |
| Context cards       | Linear issue properties, GitHub PR sidebar (all seats)                                  | Sections with hairlines, label/value rows in the page's text, a readable folder name (`<project> workspace`) with the path in the tooltip and copy, counts open their view, actions as a bordered footer. No raw workspace id.                                                                                         |
| Where a panel opens | VS Code Open to the Side, JetBrains Move to (all seats: one rule for every launcher)    | Press opens where the view declares (or focuses it); the chevron offers Main area, Split right, Left, Right, Bottom; `page.panel.open { to }` carries it on every channel. Remembering the last place per kind is deferred.                                                                                            |
| Header right edge   | VS Code editor title actions (Opus, Flash; Sol preferred one action plus a Panels menu) | One quiet icon per view declaring `threadLauncher`, pressed while open for the thread; phone folds them.                                                                                                                                                                                                               |
| Status meters       | Stats text mode                                                                         | Off by default, `host-monitor.statusMeters` turns them on.                                                                                                                                                                                                                                                             |

## Visual council (blind X/Y pairs, sides shuffled each round)

Captures: `apps/web/artifacts/r54-review/` (main | after | reference GitHub sheets at 1280 and 390). Our side's score per seat:

| Pair                         | Round 1 (Opus / Sol / Flash) | Round 2         | Round 3         | Median r3 |
| ---------------------------- | ---------------------------- | --------------- | --------------- | --------- |
| Review 1280 vs GitHub        | 7.5 / failed / 7             | 7.5 / 7.5 / 7   | 7.5 / 7.8 / 7.5 | 7.5       |
| Review 390 vs GitHub         | 7.5 / failed / 6             | 7 / 8 / 6.5     | 7.5 / 8.7 / 8.5 | 8.5       |
| Context sidebar vs GitHub PR | 7 / failed / 6               | 6.5 / 8.5 / 8.5 | 7 / 8.4 / 8.5   | 8.4       |

Sol's round 1 failed (the CLI took the prompt as an image argument); rerun in rounds 2 and 3.

Fixed between rounds: folder chevrons and guide lines, file icons and one status glyph per tree row, a stronger hunk band, 13 px code on a phone, wrapped lines hang two columns in, the directory gives way before the file name, actions moved out of the property rows into a bordered footer with split-button place menus, 8 px plan dots.

Gaps left, with reasons:

1. Review 1280 median 7.5 < 8. Every seat's top ask is syntax colour in the diff (the shared `@notrecode/web-plugin/highlight` exists; tokenising per hunk and merging with word ranges is the next change). The 1280 capture also carries the scene viewer's left rail, which the seats penalised in rounds 1–2.
2. GitHub's boxed status icons and avatar-style right-edge status in the sidebar: not copied (notrecode's status letters and left dots are the shared pattern elsewhere).
3. Remembering where each view was last placed (Sol's default): deferred.

## Syntax colour (r57, 2026-12-07)

Gap 1 above closed: the diff reads in the Files viewer's colours (`HighlightDiff`, one text per side per file through
`@notrecode/web-plugin/highlight`), the changed words marked over the colours, the tints unchanged. Line numbers one step
brighter after round 1 (Opus). The council judged the same scene against GitHub as pair-5 (1280, ours B) and pair-6
(390, ours A) of a six-pair run whose other pairs were the AI account cards; answers verbatim in
[r57-review-council/](r57-review-council/). Captures: `apps/web/artifacts/r57-cards/review-sheet-{1280,390}.png`
(base 04be794051c0 | after | GitHub).

| Pair        | Round 1 (Opus / Sol / Flash) | Round 2       | Median r2 |
| ----------- | ---------------------------- | ------------- | --------- |
| Review 1280 | 8.5 / 8.5 / 7                | 8.5 / 8.6 / 8 | 8.5       |
| Review 390  | 8 / 8 / 8                    | 8 / 8 / 8     | 8         |

Left as is: the seats' phone asks (wrapped code, the scene viewer's "Back to scenes" chip over a hunk) are the r54
layout and the capture harness, not the colours.
