# Backlog redesign: Linear's board and list, dshfiles' feed and composer (2026-12-05)

Owner round 26, item 3: "this is what you call done for the backlog? Linear tier? … The feed is a bare textarea, the
formatting is bad, the UI/UX is wrong. Analyse the whole plugin thoroughly and properly replicate a kanban + list +
feed." Screenshot: six full-height grey slabs with a bare name each, no counts, no empty state, a full-width "New item"
bar and a lone Reconcile button.

This note is the design reference for the rebuild. It extends [linear-board.md](linear-board.md) (behaviour: keys,
grouping, drag, triage) with what that note left out: **what each screen is made of and how big each part is**. Part 3
is the audit of `plugins/backlog` against it; part 4 is the slice plan.

## Sources

1. Linear docs, fetched 2026-12-05: [Board layout](https://linear.app/docs/board-layout),
   [Display options](https://linear.app/docs/display-options), [Filters](https://linear.app/docs/filters),
   [Triage](https://linear.app/docs/triage), [Triage Intelligence](https://linear.app/docs/triage-intelligence),
   [Parent and sub-issues](https://linear.app/docs/parent-and-sub-issues), [Custom views](https://linear.app/docs/custom-views)
   (peek with Space), changelog [issue selection](https://linear.app/changelog/issue-selection). The docs' board image
   (`04115ca5…-3424x1920.png`) shows the header anatomy: a list/board icon toggle, a Display button with a sliders
   glyph, column headers ending in `+` and `…`, cards with the assignee avatar top-right and a bordered property chip.
2. Linear's web app, measured from memory of the shipped app and the docs images at 1×. Numbers are ±2 px and marked
   _approx._: no Linear session was available to this run (unverified, plans/17 rule 19).
3. dshfiles' backlog plugin, read in full where it matters: `feed-view.tsx`, `composer.tsx`, `triage.ts`,
   `item-glyphs.tsx`, `board-view.tsx`, `items-view.tsx`, `item-peek.tsx`, `docs/redesign.md`, and its screenshots
   (`docs/screenshots/capture-and-triage.png`, `rich-capture.png`, `board-card-detail.png`).
4. DSH's live Backlog at http://192.168.1.44:3080: the preview browser got HTTP 401 (no session), so the live GUI was
   not inspected; dshfiles' committed screenshots stand in for it (unverified against the live build).

## 1. Linear, screen by screen

### 1.1 Top bar (view header)

| Part          | Anatomy                                                                                   | Size (approx.)               |
| ------------- | ----------------------------------------------------------------------------------------- | ---------------------------- |
| Row           | view name, then filter chips, then on the right: layout toggle, Display                   | 44 tall, 1 px hairline under |
| Layout toggle | two icon buttons (list ≡, board ▦) in one bordered segment, pressed one filled            | 28 tall, 28 per button       |
| Filter        | `Filter` ghost button with funnel glyph; active filters become chips `Priority is High ×` | chips 24 tall, 4 radius      |
| Display       | sliders glyph + "Display", opens a 320 wide popover                                       | 28 tall                      |
| New issue     | not in the bar: `C` anywhere, or `+` in a column / group header, opens the create modal   | modal 640 wide               |

There is no permanent "new issue" field. Creating is a key (`C`) or the `+` where the issue will land.

### 1.2 Display popover

Layout segment (List / Board) at the top; then rows of `label … select`: Grouping, Sub-grouping, Ordering (with a
direction toggle); then switches: Show sub-issues, Show empty groups, Completed issues; then **Display properties** as a
wrap of toggle chips (ID, Status, Assignee, Priority, Project, Due date, Labels, Estimate, Created, Updated, Links…), the
on ones filled. Rows 32 tall, popover padding 12, radius 8, `Shift V` opens it.

### 1.3 Board column

| Part          | Anatomy                                                                                               | Size (approx.)                      |
| ------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Column        | **content height**: header, cards, nothing under the last card; the lane scrolls, not the column body | 340–350 wide, 8 gap between columns |
| Header        | status glyph, name (13/500), count (13, muted, tabular), spacer, `…` and `+` (ghost, 24)              | 36 tall                             |
| Empty column  | header only; a dashed drop hint while dragging; `+` still there                                       | —                                   |
| Hidden column | "Hidden columns" lane on the right: each a row with glyph, name, count; click shows it                | 36 rows                             |
| Collapse      | a column folds into the hidden lane from its `…` menu                                                 | —                                   |

### 1.4 Card

| Row   | Content                                                                                                      | Size (approx.)                 |
| ----- | ------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| Box   | raised surface, 1 px hairline, radius 6–8, soft shadow on light; hover lifts the surface one step            | padding 12, gap 6              |
| 1     | issue id (`ENG-142`, 12, muted) … assignee avatar (18, round) top-right                                      | 16 tall                        |
| 2     | status glyph (when not grouped by status) + title, 13/500, up to 2 lines                                     | line 18                        |
| 3     | property chips: priority glyph chip, label chips (colour dot + name), estimate, due date, sub-issue progress | chips 20 tall, 4 radius, gap 4 |
| Hover | right-click / `…` opens the issue menu; the card keeps one focus ring                                        | —                              |

Priority glyphs (14 px): **no priority** three dashes; **urgent** a filled rounded square with `!` (the one coloured
glyph); **high** three bars rising, all solid; **medium** two solid + one dim; **low** one solid + two dim. Status
glyphs (14 px): backlog dashed circle, todo empty circle, in progress half-filled circle, in review three-quarter
circle, done filled circle with a check, cancelled filled circle with a cross. Sub-issue progress is a tiny pie plus
`2/5`. Due dates read `Dec 24`, red when past.

### 1.5 List

| Part         | Anatomy                                                                                                                                      | Size (approx.)        |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Group header | chevron (collapse), status glyph, name, count, spacer, `+`; tinted band, sticky                                                              | 36 tall               |
| Row          | priority glyph · id (mono, fixed 64) · status glyph · title (truncates) · spacer · label chips · due · estimate · avatar · created (`Dec 2`) | 36 tall (44 on touch) |
| Hover        | row wash; the checkbox appears in the priority seat                                                                                          | —                     |
| Selected     | accent wash, the checkbox ticked                                                                                                             | —                     |

### 1.6 Selection bar, peek, empty, keys

1. **Bulk bar**: picking issues (`X`, Shift-click) floats a bar at the bottom centre: `2 selected`, then Status,
   Priority, Assignee, Labels…, then `×`. 40 tall, radius 8, popover elevation.
2. **Peek** (`Space`): the issue opens in a side panel over the right ~45 % of the view; the list keeps its scroll;
   `Space` or `Esc` closes. The peek is the issue page: breadcrumb (`ENG-142`), title (lg), description, a properties
   column (status, priority, assignee, labels, estimate, due, parent), sub-issues with a progress bar, then activity
   and comments interleaved in one timeline, a comment box at the end.
3. **Empty view**: a glyph, "No issues", one primary "Create new issue" with its `C` keycap. A filtered view with no
   match says so and offers "Clear filters".
4. **Keyboard hints**: every menu row shows its key; the shortcuts are listed in `?`.

## 2. dshfiles: feed and composer

### 2.1 Feed (`feed-view.tsx`)

1. **Order and shape**: the Discord channel it replaced — oldest at the top, **newest at the bottom beside the
   composer**; scroll pinned to the bottom; older pages load at the top.
2. **Day separators**: `Today`, `Yesterday`, then `Monday, Dec 1`, 11 px label + a hairline running right.
3. **Entry grid**: `52px time gutter · 32px status seat · title · author`, 44 min height, 10 px block padding, radius 8,
   hover wash. A run of same-minute rows prints the time once (the others show it on hover).
4. **Title** is rendered Markdown (inline code, emphasis, refs), 15/500; done items struck through and muted.
5. **Preview**: the body's first lines, rendered Markdown, 2-line clamp, 13 muted.
6. **Chips**: attention badge, a **Suggestion** chip (wand glyph) when triage proposed something, project, tags,
   attachments / links / comments counts, freshness. Chips 20 tall, 6 radius, hairline.
7. **Activity line**: `— Agent 80c6ed moved it inbox → doing · 4 updates · 2h`, 11 px muted, under the chips.
8. **Hover toolbar**: pin, run triage, floated over the top-right edge.

### 2.2 Composer (`composer.tsx`)

1. **Card**, radius 12 (ours: 8), field-strength border, focus ring follows the draft. At rest it is one 44 px line;
   the toolbar row appears when it is used.
2. **Enter sends, Shift+Enter breaks the line** (and continues a Markdown list). The text clears at once; a failure
   puts it back with Retry. The draft survives a reload.
3. **Capture syntax**: `bug:` / `idea:` / `note:` / `question:` / `task:` kinds, `!1`–`!4` priority, `#tag`,
   `b:<id>` refs, `@` mentions; **live triage chips** under the field show what the text parses to (kind, tags, links)
   before it is sent.
4. **Toolbar**: `+` (file, item, thread, project), Status chip, Kind chip, Template, Project, the parsed chips, then
   hints (`↵ add · ⇧↵ new line · Tab complete · kind · #tags · @ items and threads`), voice, Send (28, arrow-up).

### 2.3 Triage (`triage.ts`, peek)

1. A pass proposes **only what differs** from the item (kind, status, title, tags, duplicate-of), with a confidence
   and a reason; the proposal is stored on the item, not applied.
2. The feed shows a **Suggestion** chip; the peek shows the proposal with **Accept** and **Dismiss**. The user's own
   later fixes are fed back as examples. A field the user set is never moved by triage.

## 3. Audit of `plugins/backlog` (before this change)

| Area         | Finding                                                                                                                                 | Gap vs §1/§2                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Ops          | 23 operations; list/get/create/update/move/capture/triage/reorder/comment/start/reconcile cover every board verb.                       | none for the board                           |
| Ops: triage  | `backlog.triage` **applies** at once (moves, flags); no way to ask what it would do, nor to turn a suggestion down.                     | §2.3 suggestions with accept/reject: missing |
| Store        | one JSON row per item, activity/comments/receipts tables; activity is the natural record of a dismissal.                                | none                                         |
| View model   | `board-view.ts`: groups, orderings, URL codec, drop writes, neighbours, sub-progress, feed sections — sound and tested.                 | no collapsed groups; feed newest-first       |
| Column       | `bg-muted` slab, `flex: 0 0 272px`, stretched to the lane height; header = name + count only when non-zero.                             | §1.3: no glyph, no `+`, no collapse, slab    |
| Empty column | nothing; empty board = "No item yet." line before the columns.                                                                          | §1.3/§1.6.3: no quiet empty state            |
| Card         | title, then one mono line joining every fact as text (`b:z2q6needs trackerlowNOTRE-142`: no separators).                                | §1.4: no glyphs, chips, avatar, hover menu   |
| List         | 4-column grid with status as a word; facts as one mono string; no glyphs, no avatar, no collapse.                                       | §1.5                                         |
| Top bar      | title + text segmented control + filter input + Display + Reconcile, then a **full-width "New item" field + Add** on its own row.       | §1.1: capture should be `C` / `+`            |
| Display      | an inline strip of selects and checkboxes under the header.                                                                             | §1.2: a popover, property toggle chips       |
| Bulk / menus | a strip under the header that shifts the board; property menus as button rows.                                                          | §1.6.1: floating bulk bar                    |
| Feed         | newest first, list rows reused from the List; a bare `textarea` + "Capture" button under it; Cmd+Enter sends.                           | §2.1/§2.2 nearly all                         |
| Peek         | fixed 380 px aside; plain `dt/dd` facts, a native select for status, comments and activity as separate plain lists.                     | §1.6.2                                       |
| Markdown     | bodies and comments are `pre-wrap` text; the app's renderer (`apps/web/src/web/views/markdown-view.ts`) is not reachable from a plugin. | §2.1.4/5 rendered Markdown                   |
| Phone        | columns 85 % wide, scroll-snapped; the header wraps into three rows.                                                                    | dense header, no bottom composer             |
| Tests        | `board-ui.effect.test.ts` drives every key and drop through commands; scenes feed the screenshots (stale captures).                     | new parts need cases                         |

## 4. What the rebuild does (slices)

1. **Columns**: header = collapse chevron, status glyph, name, count, estimate, `+`; columns are content height on a
   transparent lane; an empty column draws a quiet dashed "No items" row that is also its drop target; collapsed
   columns move to a narrow "Hidden" lane (URL param `hidden`).
2. **Cards**: id row with avatar; title clamped to 2 lines with the attention diamond; chip row with priority glyph,
   labels, estimate, due (danger ink when past), sub-item pie; a `…` hover button opens the item menu.
3. **List**: sticky 36 px group bands with chevron, glyph, name, count, `+`; 36 px rows (44 on a phone) in Linear's
   column order.
4. **Top bar**: one 44 px row — layout icon segment, search, active filter chips, Display popover (selects, switches,
   property toggle chips), `New` with its `C` keycap, an overflow menu for Reconcile. Capture opens on `C` or a
   column's `+` as a composer popover; the permanent field is gone.
5. **Feed and composer**: oldest-to-newest with day separators and a time gutter, rendered Markdown titles and
   previews, chips, an activity line; the composer card (one line at rest) with capture syntax highlighted in place,
   live parsed chips, Enter sends / Shift+Enter breaks; triage suggestions (`backlog.triage` `mode: preview`) inline
   with Accept (`mode: apply`) and Dismiss (`mode: dismiss`, recorded as activity).
6. **Peek**: a side panel (bottom sheet on a phone) with id breadcrumb, title, property rows with glyphs, rendered
   description, sub-items with a progress bar, one interleaved activity + comments timeline and a comment box.

Taken: Linear (§1, layout, glyph set, chip anatomy, bulk bar, peek, `C`), dshfiles (§2, feed shape, composer, triage
accept/dismiss). Not taken: Linear's colour per label and per status (DESIGN.md: identity hue does not ship; status
uses the four jobs for colour), dshfiles' 12 px composer radius (DESIGN.md caps at 8), voice and attachments (no
attachment store in the backlog yet: plans/31).
