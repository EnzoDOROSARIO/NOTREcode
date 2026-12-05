# Panel header actions (owner round 29 #1, 2026-12-05)

The need: every view (processes, backlog, reviews, runs…) has a few actions for the whole view, not a row (a new item,
refresh, open a related view). A view sits in the wide centre, in a narrow sidebar or alone on a 390 px phone, and comes
from a plugin that declares its actions as data, so the frame must draw them for any view. In a sidebar the view's own
title block is dropped (`[data-panel-header] { display: none }` in a dock body), so actions a view draws there are lost.
Plan row: [additions-2026-12-04 A5](../../plans/work/additions-2026-12-04.md#a5-panelheaderactionskind) (F6: "only thread
panels have header slots").

## References

| Product                                                                                                                                                        | Where the actions sit                                                                 | Measured / seen                                                               | Visibility                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------ |
| VS Code view title actions ([contribution points: `menus` › `view/title`](https://code.visualstudio.com/api/references/contribution-points#contributes.menus)) | Right of a sidebar view's title bar; editor actions at the right end of the tab strip | 22 px icon buttons, 16 px glyphs; `group: navigation` inline, the rest in `⋯` | Sidebar: on hover or focus of the view; editor title: always |
| JetBrains tool window toolbar _(recall)_                                                                                                                       | Same toolbar whether the tool window is docked, floating or maximized                 | Icon buttons, overflow `⋮`                                                    | Always                                                       |
| Linear view header _(recall)_                                                                                                                                  | Right of the view's own title row: filter, display, new                               | 28 px controls, text + icon                                                   | Always                                                       |
| Figma panel section headers _(recall)_                                                                                                                         | `+` and options at the right of a section title                                       | 24 px icon                                                                    | Always                                                       |

## Table

| Element                                      | Best                                                   | maocode before                                                         | Verdict                                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Actions declared as data, drawn by the frame | VS Code `menus`                                        | Each view hand-draws `PanelParts.header` actions; nothing in a sidebar | Copy: `PanelKind.actions` (title, icon, page command, input, `primary`)                                                    |
| Inline vs overflow                           | VS Code `navigation` group                             | —                                                                      | Copy: `primary` inline in declared order up to the bar's budget (strip 3, sidebar 2, phone 1), rest first in the bar's `⋯` |
| Visibility                                   | JetBrains / Linear (always)                            | —                                                                      | Copy always-visible; skip VS Code's hover reveal (touch, discoverability; the lead agreed)                                 |
| Disabled                                     | VS Code `enablement`                                   | —                                                                      | Adapt: drawn dimmed in place, tip says why (no layout jump)                                                                |
| Placement in the centre                      | VS Code editor title (strip end) vs Linear (title row) | —                                                                      | Built: the view's own title row (Linear), three primaries                                                                  |
| Placement in a sidebar                       | VS Code view title                                     | —                                                                      | Built: the sidebar's title bar (the view's header is dropped there), two primaries                                         |
| Placement on a phone                         | —                                                      | —                                                                      | Built: the title row, two 44 px primaries; the switcher row squeezed the shown tab's name to its icon even at one action   |

## Decision and opinions

1. maocode lead (`r29-panel-header-actions`, 2026-12-05): yes to icon buttons in the sidebar bar before `⋯`, always
   visible, `primary` decides inline, a disabled action stays visible with its reason; no hover variant. Idea: every view
   action gets a palette row and an optional key scoped to the focused panel (VS Code `when: focusedView`), shown in its
   tip. Not built in the demo.
2. The owner liked both layouts; decided with the maocode lead (2026-12-05): a mix. One declaration (same actions,
   order, `primary`, ⋯ overflow) feeds both: (B) the view's own title row in the main area and on a phone, (A) the
   sidebar's title bar when the panel sits in a sidebar. The frame picks from where the panel sits now, not a setting.

## Demo

Processes declares New terminal and Open preview (primary) and Show machine load (folded). Screenshots under
`apps/web/artifacts/panel-header-actions/`: `before-*` without the declaration, `desktop-center` and `desktop-center-menu`
(B), `desktop-sidebar` and `desktop-sidebar-menu` (A), `desktop-terminal-opened`, `phone-center` (B); `*-ready`,
`*-runs`, `*-usage` (Usage opens in the left sidebar: A) and `*-ready-new-item` (the palette row's form).

## Gaps

1. `processes.start` is not exposed to the palette, so a header "Start a process" cannot open its form
   (`page.palette.tool` opens forms of exposed operations only); the view's own Start card stays the way.
2. In the main area the title-row cluster sits at the pane's inset, not the page's: a view on the 880 px lane in a pane
   wider than ~930 px ends its title ~50 px left of the buttons. The frame cannot tell a lane page from a 1200 px one.
3. Moving a panel between a sidebar and the main area mounts its view again (Effect UI cannot move a keyed subtree to
   another parent): the panel, its params and its URL state stay, its unsaved in-memory state (a typed field) does not.
4. No key per action yet (the lead's idea); each action is a palette row, `<View>: <Action>` (`page.panel.action`).
5. A view that draws its own toolbar instead of the shared panel header (the Board, with its own New) declares no
   actions: the title-row cluster would sit over that toolbar.
6. Refresh (Runs) and Export (Usage) were the obvious picks but need a command into the view or a new operation; the
   declarations use existing commands: Ready work's New item (the `backlog.create` form) and Open the board, Runs' Show
   runs elsewhere, Usage's Show traces (dimmed while tracing is off).
