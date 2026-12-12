# Linear's issue board, and what the backlog board takes from it

Owner round 21, item 7: "a proper kanban: replicate Linear (board/list, drag, keyboard, filters, properties,
sub-issues…); keep dshfiles' feed view/composer for brain dumps that get auto-triaged." This note reads Linear's own
documentation and changelog (fetched 2026-12-05), compares it with the backlog plugin as it stood
(`plugins/backlog/src/ui/board.ts`) and with dshfiles' backlog (`~/dev/dshfiles/plugins/@dshfiles/backlog`), and ends
with the slices the board is built in.

## Sources

1. [Board layout](https://linear.app/docs/board-layout) — board vs list, `Cmd/Ctrl B`, `X` / `Shift X` selection,
   `Alt Shift ↑/↓` to the top or bottom of a column, hidden columns, swimlanes, `Space` to peek a card.
2. [Display options](https://linear.app/docs/display-options) — layout, grouping, sub-grouping, ordering (manual,
   priority, status, created, updated, due date), show sub-issues, show empty groups, display properties, `Shift V`.
3. [Filters](https://linear.app/docs/filters) — `F` opens the filter menu; filters are in the URL, view options are not.
4. [Parent and sub-issues](https://linear.app/docs/parent-and-sub-issues) — sub-issues inherit priority (not labels),
   parent auto-close, `Cmd Shift P` set parent, paste a list to create several sub-issues.
5. [Triage](https://linear.app/docs/triage) and [Triage Intelligence](https://linear.app/docs/triage-intelligence) —
   an intake inbox outside the workflow; accept `1`, decline `2`, duplicate `3`, snooze `H`; model suggestions shown,
   hidden or auto-applied per property.
6. [Issues](https://linear.app/docs/creating-issues) — `C` creates; property changes in the first minutes are part of
   creation, not activity.
7. [Custom views](https://linear.app/docs/custom-views) — "If peek is available … press the Space bar and turn it off by
   pressing the Space bar again."
8. [Issue selection changelog](https://linear.app/changelog/issue-selection) — Shift-click and Cmd-click select in
   lists and board columns, beside `X` / `Shift X`.
9. [shortcutfoo Linear cheat sheet](https://www.shortcutfoo.com/app/dojos/linear-app-mac/cheatsheet) — `S` status, `P`
   priority, `A` assign, `L` labels, `Shift E` estimate, `Shift D` due date, `Space` peek, `X` select, `Cmd A` select
   all, `Esc` clear selection, `Cmd Shift ↑` open parent. (Third-party; consistent with the Linear pages above.)
10. [Scrum in Linear](https://scrumpy.it/blog/how-to-run-scrum-in-linear) — the estimate scales: exponential
    (1, 2, 4, 8, 16), Fibonacci (1, 2, 3, 5, 8), linear (1–5), t-shirt. (Third-party.)

## What Linear does

1. **One view, two layouts.** Every issue view is a list or a board of the same issues, toggled with `Cmd/Ctrl B`; the
   ordering is shared, so a board ordered by priority lists in the same order.
2. **Group by any property.** Status (default), assignee, priority, label, parent issue, project, cycle… or none.
   Dragging a card between groups _sets that property_ ("it will automatically adopt the properties of that
   grouping"). Each group header shows its count, or its estimate total.
3. **Ordering.** Manual (the board default, shared by everyone), priority, status, created, updated, due date;
   reversible except manual. `Alt Shift ↑/↓` moves to the top or bottom of the column.
4. **Display options.** Show sub-issues, show empty groups, and which properties a card or row shows (ID, status,
   assignee, priority, estimate, labels, due date, created, updated…). Filters refine _which_ issues; display
   properties only change _what a row shows_.
5. **Filters in the URL.** "The applied filters are also reflected in the browser URL … opening the link applies the
   same filters." Linear keeps view options out of the URL; notrecode keeps both (AGENTS.md: shareable filters, sorting
   and layout live in the URL).
6. **Keyboard first.** `J`/`K` or arrows move the highlight; `X` toggles selection, `Shift X` / `Shift ↑↓` extend it,
   `Cmd A` selects all, `Esc` clears; `S`, `P`, `A`, `L`, `Shift E`, `Shift D` open the matching property menu for the
   highlight _or the whole selection_; `Space` peeks; `Enter` opens; `C` creates; `F` filters; `Shift V` display
   options.
7. **Peek.** A side panel over the list, opened and closed with `Space`, so the list keeps the keyboard.
8. **Sub-issues.** A parent shows its sub-issues and their progress; sub-issues inherit priority, not labels; optional
   parent auto-close when all sub-issues are done.
9. **Triage.** Intake lands outside the workflow and is accepted, declined, merged as a duplicate or snoozed; a model
   suggests properties and duplicates, auto-applied only where a team allows.

## Where the board stood

`plugins/backlog/src/ui/board.ts` before this round: status columns only, drag or `←/→` to move one card, `↑/↓` between
cards, one URL filter (`all` / `attention`), a 380 px item sheet with status, links, spend, comments and activity.
Items had priority, tags, assignee, parent, links, but no estimate, no due date and no manual order. No list view,
grouping, ordering, selection or property shortcuts.

dshfiles' backlog (`README.md` "Capture", "Feed, board and freshness", "Automatic triage") adds the part Linear does not
have: a one-line **capture** composer whose text carries structure (`bug:`, `!1`…`!4`, `#tag`, `b:<ref>`), a **feed**
ordered by activity and grouped like a chat history (Today, Yesterday, This week, Earlier), and **auto-triage** that
proposes kind, status, tags and a duplicate, applying it only above a confidence threshold.

## Verdicts

| #   | Linear / dshfiles idea                                                                            | Verdict | notrecode                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | Board and list layouts of one view, `Cmd/Ctrl B` toggles                                          | `ADOPT` | `layout=board\|list` in the URL; `Mod+B` (and a segmented control) toggles.                                                                                                       |
| L2  | Group by status, assignee, priority, label, parent, or none                                       | `ADOPT` | `group=status\|priority\|assignee\|label\|parent\|none`. Project and cycle have no notrecode equivalent yet.                                                                      |
| L3  | Drag across groups sets that group's property                                                     | `ADOPT` | A drop is a typed command: status → `backlog.move`; priority, assignee, label, parent → `backlog.update`. Label grouping adds the label and drops the source one.                 |
| L4  | Manual order, shared by everyone; `Alt Shift ↑/↓` to top/bottom                                   | `ADOPT` | Item `rank` (a number), written by `backlog.update { rank }`; a drop between two cards takes the midpoint, so one write reorders.                                                 |
| L5  | Ordering by priority, created, updated, due date; reversible                                      | `ADOPT` | `order=manual\|priority\|created\|updated\|due` and `desc`.                                                                                                                       |
| L6  | Display properties, show empty groups, show sub-issues                                            | `ADOPT` | `props=` (comma list), `empty=1`, `subs=0`.                                                                                                                                       |
| L7  | Filters in the URL                                                                                | `ADAPT` | Filters _and_ display options in the URL (AGENTS.md rule), one typed `PluginUrl` declaration.                                                                                     |
| L8  | `J`/`K`, `X`, `Shift X`, `Cmd A`, `Esc`; `S`/`P`/`A`/`L`/`Shift E`/`Shift D` act on the selection | `ADOPT` | The same keys, each a board Message, so WebMCP and tests drive them without simulated input. A property key opens a small menu; digits pick an option, as in Linear and dshfiles. |
| L9  | Peek with `Space`                                                                                 | `ADOPT` | The existing item sheet becomes the peek: `Space` toggles it on the highlight, `Enter` opens it, `Esc` closes it.                                                                 |
| L10 | Estimate scales (exponential, Fibonacci, linear, t-shirt)                                         | `ADAPT` | One integer `estimate` (points); the scale is a board setting later. Group headers sum it.                                                                                        |
| L11 | Due date                                                                                          | `ADOPT` | `dueOn` as a calendar day (`YYYY-MM-DD`), never a timestamp: a due date has no time zone.                                                                                         |
| L12 | Sub-issues with progress on the parent                                                            | `ADOPT` | Parent/child already exist (`backlog.split`); rows show `done/total`, list nests children under their parent.                                                                     |
| L13 | Triage inbox: accept / decline / duplicate / snooze                                               | `ADAPT` | The `inbox` column is the triage queue; accept = move to todo, decline = dropped. Snooze and duplicate merge are deferred.                                                        |
| L14 | Triage Intelligence auto-applies suggestions only where allowed                                   | `ADAPT` | `backlog.triage`: deterministic capture grammar first, then (opt-in) the decide plugin's judge; never overrides a field a person set.                                             |
| L15 | Swimlanes (sub-grouping as rows)                                                                  | `DEFER` | A second grouping axis doubles the layout work; later.                                                                                                                            |
| L16 | Saved custom views, "set as default for the workspace"                                            | `DEFER` | A link is the saved view for now (everything is in the URL).                                                                                                                      |
| D1  | dshfiles capture composer with grammar (`bug:`, `!1`, `#tag`, `b:<ref>`)                          | `ADOPT` | `backlog.capture`: one text in, items out (one per non-empty line when the text is a list), parsed by the same grammar; replaces README row 5's earlier `REJECT`.                 |
| D2  | dshfiles feed ordered by activity, grouped Today / Yesterday / This week / Earlier                | `ADOPT` | `layout=feed`: the third layout, with the capture box pinned under it.                                                                                                            |
| D3  | dshfiles auto-triage with a confidence threshold                                                  | `ADAPT` | Off by default (`triage: 'off' \| 'rules' \| 'decide'`): rules are free; `decide` spends tokens, so it is opt-in (AGENTS.md "Writing plugins" 1).                                 |

## Slices

Each slice is one revision, land-ready in this order:

1. This note.
2. Item properties: `estimate`, `dueOn`, `rank`; `backlog.update` sets them; old rows decode with defaults.
3. The view model: a pure `board-view.ts` (filter, group, order, display options, URL codec), unit tested.
4. The board UI on that model: list/board layouts, grouping, ordering, display menu, keyboard selection and property
   shortcuts, drag across groups and within a group, peek.
5. Capture and triage: `backlog.capture` (grammar) and `backlog.triage` (rules, opt-in judge), the feed layout and its
   composer.
