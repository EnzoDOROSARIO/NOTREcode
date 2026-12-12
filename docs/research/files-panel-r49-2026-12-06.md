# Files panel, round 49 (2026-12-06): rendered documents, changed-files tree, quick diff peek, folder toggles, icons

The owner's five asks on the Files panel (`plugins/tools-core/src/ui/files.ts`), each replicated from the software that
solved it best. Contact sheets (main | after | reference, 1280 and 390): `apps/web/artifacts/r49-files/`.

## References

| Ask                    | Reference                                                                                          | What we took                                                                                                                                                                                                                          | Source                                                                                                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Markdown viewer     | GitHub file view: Preview / Code above a README, `#L42` opens the code                             | Preview default, Source in the panel's URL state; a line, find or the inline diff turn to Source; relative links open in the panel at their `#L` line; h1/h2 over a hairline, 880 px measure                                          | live github.com capture, `gh-readme-*`                                                                                                                                           |
| 1. package.json        | VS Code NPM Scripts view (Run per script), WebStorm package.json gutter Run                        | name/version/licence head, scripts in manifest order with Run (`page.terminal.run`, `<manager> run <script>`, manager from `packageManager` or lock file, `cd` into nested packages), dependency tables; unparsable file stays source | [vscode npm extension](https://github.com/microsoft/vscode/blob/main/extensions/npm/README.md), [bobbyhadz screenshot](https://bobbyhadz.com/blog/run-npm-command-within-vscode) |
| 2. Changed-files views | VS Code Source Control View as List / View as Tree, `explorer.compactFolders`; GitHub PR file tree | List / Tree segmented switch, per panel (URL state); single-child chains compacted into one row; all folders open first                                                                                                               | [VS Code SCM docs](https://code.visualstudio.com/docs/sourcecontrol/overview), live PR capture                                                                                   |
| 3. Quick diff peek     | VS Code gutter decorations + inline peek; JetBrains gutter popup                                   | bars green/blue, red wedge for removals; peek under the change: `Change n of m`, +N −M, ↑ ↓, Open diff, × / Esc; no revert                                                                                                            | [VS Code staging docs](https://code.visualstudio.com/docs/sourcecontrol/staging-commits)                                                                                         |
| 4. Folder toggle       | VS Code explorer, WAI-ARIA tree                                                                    | whole row toggles, → opens/enters, ← closes/climbs, one tab stop, in both trees                                                                                                                                                       | (recall) + APG tree pattern                                                                                                                                                      |
| 5. Icons               | VS Code Seti / Material Icon Theme, git decorations                                                | own ~10-glyph set (Lucide shapes, ISC), token colours, folders tinted by name, M amber / A green / D red / R blue letters and names, deleted struck                                                                                   | [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme)                                                                                         |

Skipped on purpose: side-by-side Markdown preview (no room on a phone), revert/stage in the peek (the panel reads),
rename/drag in the tree, folder rollup counts (GitLab), type-ahead in the tree (later).

Found on the way: on main a deleted file's `D` drew grey — the letter's own `color: fg-muted` atomic class raced the
status colour in the one stylesheet. Fixed in the icons revision.

Item 4 on main: a live scratch instance (`main-live-folder-click.png`) showed a workspace folder row already toggled by
click and by → / ←; the gap was the changed-files list, which had no folders at all. Item 2 adds them with the same keys.

## ask-rephrased, round 1 (neutral description, no notrecode names), answers verbatim

Prompt: a web coding workbench's file panel beside an agent chat; five pains stated as user pain; four questions (which
products, what to copy and skip, the usual steps, one idea we would not think of).

### Opus 5.5 (claude -p)

```
1. Rendered view + run script
   1. Best: GitHub file view's Preview | Code | Blame switch. VS Code Open Preview to the Side (Ctrl+K V). VS Code NPM Scripts view, plus the Run Script link it puts above "scripts" in package.json.
   2. Copy: a small switch in the viewer header, with Preview as default for .md. One key flips Preview/Code, and the scroll spot is kept. For package.json, Preview is a list of scripts: name, command in mono, ▶ Run button, about 32 px rows on desktop, 44 px on touch.
   3. Skip: side-by-side split on phone. Skip live-render editing.
   4. Steps: pick view by file type → remember last choice per type → match rendered block to source line so the switch keeps place → Run asks once, then sends to agent terminal → show a status chip.
2. Changed files as a tree
   1. Best: GitHub PR Files changed tree. VS Code Source Control View as Tree / View as List. JetBrains Commit window Group By → Directory.
   2. Copy: list/tree toggle saved in URL. Folder chains with one child collapse into one row (src/ui/panel). Each folder shows a changed-file count. A filter box narrows the tree but keeps parent folders.
   3. Skip: JetBrains changelists. Too heavy.
   4. Steps: build tree from paths → join one-child folder chains → roll counts up to folders → open all by default under ~30 files, else open only the first level → keep the selected file in view.
3. See old lines without full diff
   1. Best: VS Code quick diff peek (click gutter mark; Alt+F5 / Shift+Alt+F5 jump to next/previous change). JetBrains gutter-mark popup (old text, Rollback, Show Diff). Zed expand diff hunk inline (⌘').
   2. Copy: click gutter mark or press a key → old lines open in place under the hunk. Faint red, no line numbers, Esc closes. Header row: 2 of 7 changes, ↑ ↓ jump, link to "full diff".
   3. Skip: rollback/stage buttons (viewer is read-only). Skip floating popups on phone. Inline only.
   4. Steps: map each hunk to its new-file line → make gutter marks real buttons with an aria-label ("modified, 3 lines removed") → key to toggle hunk under cursor + key for all → on phone, wider tap strip (≥24 px) on the gutter.
4. Folder open/close
   1. Best: WAI-ARIA APG Tree View pattern. VS Code Explorer. macOS Finder list view.
   2. Copy: click anywhere on a folder row toggles it. → opens, or moves to first child. ← closes, or moves to parent. Enter/Space toggles. Home/End. Type-ahead. * opens all sibling folders. One Tab stop per tree (roving tabindex), aria-expanded. Rows 22–24 px desktop, 44 px touch, chevron 16 px.
   3. Skip: double-click to open. Skip a chevron as the only hit target.
   4. Steps: one shared tree component for every tree → keep open state per tree in storage → focus ring 1 px, accent colour, 4 px radius → Alt+click opens/closes all below.
5. Scan by type and status
   1. Best: VS Code file icon themes (Seti, Material Icon Theme) + Git decorations. JetBrains file-status colours. GitHub PR tree status squares.
   2. Copy: 16 px coloured icon per type, about 12 colours max. Status letter A/M/D/R/U right-aligned, fixed width, bold mono. Filename tinted the same colour. Deleted = strikethrough + muted. Folders get a dot when anything inside changed. Letter + colour, never colour alone.
   3. Skip: icon packs with 1000+ glyphs. Skip rainbow folder icons.
   4. Steps: map extension → icon in one table → define status tokens, contrast ≥4.5:1 in light and dark → put status in the aria-label too.
6. Idea you not think of: GitHub rich diff for prose. In Markdown Preview, changed blocks get a thin green/amber left bar. Tap the bar → the old block shows inline, struck out, same as point 3. Diff and rendered view become one view, not two modes.
```

### GPT 6.2 Sol (codex exec, read-only)

```
1. Rendered files and scripts
   VS Code's Markdown Preview makes docs readable with source close at hand. WebStorm's Run npm scripts gutter action puts Run beside each script. Open Markdown in Preview and package.json in Scripts, with Source one click away. Use 44 × 44 px touch targets. Sanitize Markdown → show script names and commands → run the chosen script with the repo's package manager from that package's directory → show output, Stop and exit status. Skip split preview and Debug controls.
2. Changed files by folder
   VS Code Source Control's View as Tree preserves folder context. GitHub pull requests' Files changed file tree jumps straight to the chosen file. Put Changed / All above one shared tree. Build folders from changed paths → sort folders first → preserve expanded branches and scroll. Open deleted files from the base revision. At 390 px, show the viewer full width and have Back to files restore the focused row. Skip compressed folder chains and the stacked review diff.
3. Original lines in the viewer
   VS Code's Quick Diff opens an inline peek from the gutter. IntelliJ IDEA's VCS gutter markers reveal the original lines on click. Put one peek above the current lines with base line numbers. Map hunk ranges → anchor pure deletions at the next surviving line or end of file → label pure additions Added lines. Give keyboard and touch users Previous change, Next change and Show change buttons. Enter activates. Esc closes the peek and restores focus. Skip rollback and staging.
   Unexpected idea. Give changed blocks in Markdown Preview a Before button that renders the base version in place.
4. Folder disclosure
   VS Code's Explorer makes the whole folder row clickable. Finder's List View disclosure chevrons show which folders are open. Give each folder one click or tap target, including its chevron. Use 28 px desktop rows, 44 px touch rows, 16 px indentation, 5 px corners and quiet 1 px pane borders. Wire one tab stop and aria-expanded → check both trees by mouse, touch and keyboard. ↑/↓ move between visible rows. → expands or enters. ← collapses or goes to the parent. Enter toggles folders or opens files. Skip Finder's double-click navigation.
5. File type and change status
   VS Code's Seti File Icon Theme distinguishes file types at a glance. GitHub Desktop's Changes status icons make edits easy to spot in a separate column. Use 16 px type icons and a fixed 24 px trailing slot for bold, coloured A, M and D, with full status names for screen readers. Resolve exact filename → extension → generic icon. Truncate long names ahead of the status slot and check that letters remain distinct in grayscale. Skip full-row tints and staging checkboxes.
⚠ Product features recalled from knowledge. Pixel sizes are proposed workbench targets.
```

### DeepSeek 4.1 Flash (OpenCode Go API, run by the lead with briefs/flash-seat.sh)

```
1. Markdown + package.json
- Products: GitHub Markdown Preview/Code tabs; VS Code Markdown Preview (Ctrl+Shift+V) and side preview (Ctrl+K V); IntelliJ/WebStorm Run gutter icon on npm scripts; VS Code NPM Scripts view as fallback. Why: one-click rendered/raw, script actions near source.
- Copy: Rendered/Raw toggle, raw link, code-copy, sanitized rendering; run icon with confirmation and output pane. Skip web auto-running arbitrary scripts or fancy typography.
- Build: detect type → render safely → keep raw one click away → parse scripts → add run action + output → keyboard focus restoration.
- Wildcard: package.json "scripts dashboard" grouped by lifecycle with last-run status.
2. Flat changed-file list
- Products: GitHub PR File tree toggle; GitLab MR File tree; VS Code Source Control Changes tree. Why: folder hierarchy plus aggregate status.
- Copy: tree/list toggle, persisted expansion, folder rollups (M3 A1 D1), selected-file state. Skip auto-expanding huge folders.
- Build: build tree from paths → aggregate status per folder → virtualize large changes → keyboard tree behavior → persist per repo.
- Wildcard: collapsed folders show churn/risk heat, not just counts.
3. Old content from gutter
- Products: JetBrains Show Diff gutter popup; VS Code diff Toggle Inline View; GitHub Blame/View file at revision. Why: lightweight before/after without leaving context.
- Copy: click marker → popover with old/new lines; Esc closes, Enter opens full diff; word-level highlight. Skip always-on blame noise.
- Build: map hunks to gutter decorations → popup content → keyboard and touch long-press → fallback to full diff.
- Wildcard: long-press a changed line shows a "ghost" prior line; gutter minimap shows change density.
4. Predictable folder open/close
- Products: VS Code Explorer; GitHub Primer TreeView. Why: proven keyboard/mouse tree model.
- Copy: Up/Down move; Right expands or enters first child; Left collapses or goes to parent; Home/End; Enter/Space; type-ahead; aria-expanded, roving tabindex, visible focus. Mouse: chevron toggles, row selects; do not toggle on row click. Touch: 44px targets.
- Skip: hover-only chevrons. Build: implement ARIA tree pattern → persist expansion → test RTL/touch.
- Wildcard: two-zone row: chevron toggles, label opens; undo after collapse.
5. Scan by file type and status
- Products: GitHub PR file list file-type icons + A/M/D badges; GitLab file icons; VS Code File Icon Theme (Seti/Material). Why: fast type recognition and status salience.
- Copy: muted extension icons, status badge letter + color + shape, legend, accessible labels; 28–32px desktop/44px touch rows, 4–6px radius, quiet 1px borders. Skip color-only status and excessive brand icons.
- Build: icon map → status badge → dark/light contrast → legend → scan testing.
- Wildcard: status also as a left edge stripe; deleted files use a distinct struck/ghost icon.
```

### Merge

| Point | Agreed                                                 | Disagreed                             | Decision                                                                                |
| ----- | ------------------------------------------------------ | ------------------------------------- | --------------------------------------------------------------------------------------- |
| 1     | all three: Preview default, Source one click           | output pane in the panel (Sol, Flash) | Run opens the existing terminal panel (`page.terminal.run`): one runner, golden rule 15 |
| 2     | Opus, Flash: tree/list toggle, compacted chains (Opus) | Sol skips compaction                  | compacted, as VS Code and the owner asked                                               |
| 3     | all: inline peek, Esc, prev/next, no revert            | Flash: popover                        | inline under the change (Opus, Sol; works on a phone)                                   |
| 4     | Opus, Sol: whole row toggles                           | Flash: chevron toggles, row selects   | whole row (owner's ask; VS Code)                                                        |
| 5     | all: letter + colour, filename → extension → generic   | —                                     | as agreed; deleted names struck (Opus, Flash)                                           |

Deferred ideas: Markdown Preview with changed blocks marked and a Before toggle (Opus, Sol), folder rollup counts (Opus,
Flash), type-ahead (Opus, Flash).

## Visual council

Round 1 (2026-12-07 00:10): five blinded pairs, our 1280 + 390 captures against the reference, sides shuffled (ours was
B, A, A, B, B). Opus through `claude -p` (reads the images), Sol through `codex exec -i`. The DeepSeek seat's only route
here (`briefs/flash-seat.sh`, the OpenCode Go chat API) takes text, not images, so it did not score pictures; its
round-1 product answer above stands.

| Pair                  | Opus: ours / ref | Sol: ours / ref | Median ours | Ship (both) |
| --------------------- | ---------------- | --------------- | ----------- | ----------- |
| p1 README rendered    | 8 / 6.5          | 8.5 / 7.5       | 8.25        | ours        |
| p2 package.json       | 8.5 / 4.5        | 9 / 6.5         | 8.75        | ours        |
| p3 changed-files tree | 8.5 / 6.5        | 8.5 / 7.5       | 8.5         | ours        |
| p4 quick diff peek    | 8.5 / 5.5        | 8.5 / 7         | 8.5         | ours        |
| p5 typed icons        | 7.5 / 5          | 8.5 / 6.5       | 8.0         | ours        |

What they named, and what we did:

1. Phone README: long code lines and table cells run past the edge (both). Deliberate: the block scrolls inside its frame
   (measured 356 px shown of 451 px), as GitHub's mobile README does; wrapping code would break its lines.
2. Phone changed-files rows are tall (Opus): 44 px touch targets, AGENTS.md rule 5; kept.
3. Icons use fewer colours than Material (Opus): deliberate, the set is the theme's tokens only.
4. The weaker references are tutorial and docs screenshots (npm scripts, the VS Code peek, the Material gallery), which
   flatters our side on p2, p4 and p5; GitHub's pages were captured live.
