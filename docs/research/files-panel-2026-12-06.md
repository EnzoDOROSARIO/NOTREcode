# Files panel: rebuilt from the need (2026-12-06)

Owner round 38 item 4: the Files panel ported from dshfiles is "one of the worst UI/UX". This note goes back to the
need instead of the port: what a person does with an agent's checkout next to its thread, which software does each part
best, what we copied, and what we left out. The dshfiles port is not a reference.

## The need (as asked, neutral)

A person runs coding agents, each in its own checkout of a repository (one per thread). Next to the thread, in a
dockable panel (often half the window or narrower, also a 390 px phone), they want to: find a file fast by name, read it
with syntax colours, land on a line an agent linked (`src/a.ts:42`), see what the agent changed in that file against
the base revision, make a small edit and save it while the agent may be writing the same file, search inside the open
file, and do all of it by keyboard. Thousands of files, some ignored, binary, images or huge. Several panels at once,
each with its own state; the file and line survive a reload and are a shareable URL.

What went wrong (the owner's screenshot `r38-img3`, our 1280 and 390 captures): the tree sits above the file, so a long
tree pushes the code off screen and the code squeezes the tree to 40 %; the only way to a file is expanding folders; a
deep path is one truncated string; nothing shows what the agent changed; Edit swaps the coloured code for a plain text
box; on a phone the tree and the code fight for the same column.

## References

| Product                     | Why it is the reference                                                                     | Source                                                                                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VS Code (and Cursor)        | The editor most people read code in: explorer, Quick Open, breadcrumbs, find widget, gutter | [User interface](https://code.visualstudio.com/docs/getstarted/userinterface), [Code navigation](https://code.visualstudio.com/docs/editing/editingevolved)                                                                                                 |
| GitHub code view (2023)     | The best _reader_ of someone else's checkout in a browser, with a tree beside the file      | [Crafting a better, faster code view](https://github.blog/engineering/crafting-a-better-faster-code-view/), [A better way to search, navigate…](https://github.blog/developer-skills/github/a-better-way-to-search-navigate-and-understand-code-on-github/) |
| Zed                         | Changes against the base drawn _inside_ the file: gutter bars, expandable hunks             | [Zed Git docs](https://zed.dev/docs/git)                                                                                                                                                                                                                    |
| Sourcegraph / GitHub mobile | A tree and a file on a narrow screen: one at a time, drill down and back                    | _(recall)_                                                                                                                                                                                                                                                  |

### Anatomy and measurements

1. **VS Code** _(recall, measured on 1.95)_: explorer 22 px rows, 8 px indent step plus a chevron, indent guides, a
   file-type icon, git decorations on the row (name tinted, `M`/`A`/`U` letter right-aligned, a dot on a folder that
   holds changes). Quick Open (⌘P): one input, fuzzy, recently opened first, the folder dimmed after the name, `:42`
   jumps to a line, `file:42` opens at a line. Breadcrumbs above the editor: one button per folder, each opens that
   folder's siblings. Find (⌘F): a small box docked top-right of the editor, `3 of 12`, ↑ ↓, Enter / ⇧Enter, Esc closes,
   every match tinted and the current one stronger. Gutter: a 3 px bar per added (green) or modified (blue) line, a
   red wedge where lines were deleted; clicking it peeks the hunk. Always editable; a dot on the tab while dirty; a file
   changed on disk with no edits reloads silently, with edits Save offers Compare / Overwrite.
2. **GitHub code view**: the tree is a left column beside the file, collapsible, with a **Go to file** box at its top
   (`t`); the file header is breadcrumbs (`repo / src / file.ts`, each a link) then the actions; line numbers are links
   (`#L12`); the file stays the page's own text so the browser's find works (they tried their own Ctrl+F and users
   rejected it: GitHub is a page, not an app). Reading is the default; the pencil opens an editor. Their editor keeps
   colours by laying the highlighted lines over a real `textarea` with the same metrics (the blog's "textarea and an
   overlay"), which is how a browser editor stays a text box and still looks like code.
3. **Zed**: hunks drawn in the file itself, not in a second view: gutter bars (added / modified / deleted), "expand all
   hunks" (⌘") interleaves the deleted lines in red under the hunk, Esc folds them back; go to next / previous hunk.
4. **GitHub mobile / Sourcegraph narrow** _(recall)_: one column; the tree is a list, a file replaces it, Back returns to
   the folder you came from; the path collapses to the file name.

### Element → best → today → verdict

| Element                    | Best at it                                  | Today (port)                            | Verdict                                                                                                                                                                       |
| -------------------------- | ------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tree beside the file       | GitHub, VS Code                             | tree stacked above the file, ≤ 40 %     | **Copy**: a 260 px left column, hidden with one button; narrow pane = one view at a time                                                                                      |
| Go to file                 | GitHub (in the tree), VS Code ⌘P            | none                                    | **Copy GitHub's placement, VS Code's keys**: the box at the top of the tree, ⌘P focuses it, results replace the tree while it has text, `:42` and `path:42`                   |
| Breadcrumbs                | VS Code, GitHub                             | one truncated path string               | **Adapt**: one button per folder, pressing one reveals it in the tree (a sibling dropdown per segment is later)                                                               |
| Change markers in the file | Zed, VS Code                                | none                                    | **Copy Zed**: gutter bars on added lines, a wedge where lines were deleted; **Changes** interleaves the deleted lines in the same viewer                                      |
| Changed files list         | GitHub PR tree, VS Code SCM                 | none                                    | **Adapt**: a **Changes** tab beside **Files** in the tree column, status letter and +/− per file                                                                              |
| Find in file               | VS Code                                     | none (browser find hits the whole page) | **Copy**: ⌘F box top-right of the code, `n of m`, Enter / ⇧Enter, Esc                                                                                                         |
| Edit                       | GitHub (overlay), VS Code (always editable) | plain text box, colours lost            | **Copy GitHub's overlay**: Edit keeps the same view, colours and line numbers; the text box lies over them. Reading stays the default (an agent's checkout, a phone keyboard) |
| Conflict with a disk write | VS Code                                     | Reload / Overwrite banner               | **Keep** (it was right)                                                                                                                                                       |
| Phone                      | GitHub mobile                               | tree and code fight for one column      | **Copy**: one view at a time, Back to the tree, 44 px rows                                                                                                                    |
| Status bar                 | VS Code                                     | path:line and size under the code       | **Skip**: the breadcrumb names the file, the selected line is drawn; one less row on a phone                                                                                  |
| Tabs of open files         | VS Code                                     | none                                    | **Skip**: the dock's tabs are the tabs; a second Files panel is a second file                                                                                                 |

### What none of them do that we need

1. The base is the thread's own base (`reviews.threadDiff`), not `HEAD`: an agent's several revisions read as one change.
2. The panel must degrade: without the reviews plugin there are no change markers and no Changes tab, and nothing else
   changes.
3. Quick open must search the panel's thread's checkout, not the installation's default workspace (`fs.mentions` gains
   `thread`, as `fs.list` has).

## Outside answers

Round 1 (neutral need, no default) went to the NOTREcode lead (`session-bec16f09`, correlation `r38-files-panel`) at
12:16, asking it to answer and forward to two fresh agents on different providers: this session cannot start subagents
(delegation depth 1 of 1). A nudge followed at 13:08. **No answer had come by the end of the work (13:25)**, so round
2 (our default, shown for critique) was never sent: sending it before round 1 is answered would anchor the answer. The
decisions below rest on the references above alone; an outside round can still revise them.

## Decisions

| Decision                                                                                       | Why                                                                                                                            | Status    |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------- |
| Tree column beside the file, 260 px, hidden with one button; narrow pane: one at a time + Back | GitHub, VS Code; GitHub mobile for narrow. "Narrow" is the pane's width (`paneCompact`, < 42rem)                               | DECIDED   |
| Go to file in the tree's bar (no title: the tab names the panel), ⌘P, `path:42`, `:42`         | GitHub's placement, VS Code's keys and syntax                                                                                  | DECIDED   |
| Breadcrumbs reveal the folder in the tree; no sibling dropdown yet                             | VS Code's dropdown is a second picker beside Go to file; deferred until asked                                                  | PREFERRED |
| Find box of our own (⌘F), not the browser's                                                    | The browser's find hits every panel of the dock; GitHub's argument (a page) does not hold here                                 | DECIDED   |
| Changes from `reviews.threadDiff`, called by id                                                | The thread's own base; reviews builds on tools-core, so no import, and no reviews = no marks only                              | DECIDED   |
| Changes inline in the same viewer (Zed), not a second diff view                                | One renderer (golden rule 15), the whole file stays in view; `+N −M` toggles it, kept in the URL                               | DECIDED   |
| Edit = a text box laid over the highlighted lines (GitHub), reading stays the default          | Keeps colours, numbers, marks; an agent writes the same checkout and a phone keyboard argues against always-editable (VS Code) | DECIDED   |
| No status bar, no file tabs, no case/word/regex toggles in find                                | The breadcrumb names the file; the dock's tabs are tabs; toggles wait for a request                                            | DECIDED   |

## Built

Revisions (oldest first): `fs.mentions` gains `thread`; tree beside the file + breadcrumbs; Go to file; find; changes
against the base; edit in place (+ the browser test); feature entry and evidence; the text helpers as one namespace.

| Reference                                      | notrecode                                                                                                                                                                           |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the port (owner's `r38-img3`, not in the repo) | [after, populated scene 1280](../../apps/web/artifacts/scene-tools-core-files-populated-1280-dark.png), [phone](../../apps/web/artifacts/scene-tools-core-files-phone-390-dark.png) |
| GitHub Go to file / VS Code Quick Open         | [desktop](../../apps/web/artifacts/desktop-files-01-go-to-file.png), [phone](../../apps/web/artifacts/phone-files-01-go-to-file.png)                                                |
| GitHub code view editor (overlay)              | [desktop](../../apps/web/artifacts/desktop-files-02-edit.png), [phone](../../apps/web/artifacts/phone-files-02-edit.png)                                                            |
| VS Code find box                               | [desktop](../../apps/web/artifacts/desktop-files-03-find.png), [phone](../../apps/web/artifacts/phone-files-03-find.png)                                                            |
| Zed expanded hunks, VS Code gutter and letters | [desktop](../../apps/web/artifacts/desktop-files-04-changes.png), [phone](../../apps/web/artifacts/phone-files-04-changes.png)                                                      |

Gaps closed after looking at the captures: the tree title repeated the tab (moved Go to file into that bar); typing near
the right edge scrolled the line numbers away (sticky gutter, as VS Code's); ⌘P was lost when focus sat outside the
panel (the code region is now a tab stop).

Gaps left, on purpose or for later:

1. Tab in the editor moves focus instead of indenting (no caret-placing command in Effect UI yet); a caret is placed by
   clicking, not by line number.
2. No virtualisation: 5 000 lines drawn at most, as before (GitHub virtualises; our viewer says how many lines it left).
3. Changed-files filter is an icon toggle with a count; VS Code and GitHub use a separate view. Tabs over the tree were
   considered and not built: two tab rows (the dock's, then these) would read as nested chrome.
4. A deleted file in the changed list is greyed, not openable: its old text is not read.
5. The save conflict has no Compare (VS Code offers one); Reload / Overwrite only.
