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

| Element                                      | Best                                                   | maocode before                                                         | Verdict                                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Actions declared as data, drawn by the frame | VS Code `menus`                                        | Each view hand-draws `PanelParts.header` actions; nothing in a sidebar | Copy: `PanelKind.actions` (title, icon, page command, input, `primary`)                                                                |
| Inline vs overflow                           | VS Code `navigation` group                             | —                                                                      | Copy: `primary` inline in declared order up to the bar's budget (strip 3, sidebar 2, phone 1), rest first in the bar's `⋯`             |
| Visibility                                   | JetBrains / Linear (always)                            | —                                                                      | Copy always-visible; skip VS Code's hover reveal (touch, discoverability; the lead agreed)                                             |
| Disabled                                     | VS Code `enablement`                                   | —                                                                      | Adapt: drawn dimmed in place, tip says why (no layout jump)                                                                            |
| Placement in the centre                      | VS Code editor title (strip end) vs Linear (title row) | —                                                                      | Built: strip end. Alternative shown: title row                                                                                         |
| Placement on a phone                         | —                                                      | —                                                                      | Built: the switcher row; measured it squeezes the shown tab's name to its icon even at one action, so the title row reads better there |

## Decision and opinions

1. maocode lead (`r29-panel-header-actions`, 2026-12-05): yes to icon buttons in the sidebar bar before `⋯`, always
   visible, `primary` decides inline, a disabled action stays visible with its reason; no hover variant. Idea: every view
   action gets a palette row and an optional key scoped to the focused panel (VS Code `when: focusedView`), shown in its
   tip. Not built in the demo.
2. The owner decides before anything lands (golden rule from the lead).

## Demo

Processes declares New terminal and Open preview (primary) and Show machine load (folded). Screenshots under
`apps/web/artifacts/panel-header-actions/`: `before-*` without the declaration, `desktop-center`, `desktop-sidebar`,
`desktop-sidebar-menu`, `desktop-terminal-opened`, `phone-center`; `*-alt-title-row` is a picture of the alternative made
by moving the drawn buttons into the view's title row in the page, not shipped code.

## Gaps

1. `processes.start` is not exposed to the palette, so a header "Start a process" cannot open its form
   (`page.palette.tool` opens forms of exposed operations only); the view's own Start card stays the way.
2. The phone switcher row loses the shown tab's name with any action in it.
3. No palette row or key per action yet (the lead's idea).
