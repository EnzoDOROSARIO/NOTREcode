# Workstreams panel: its `…` menus in the top layer

A row's, a group's, a board lane's and the phone header's `…` menus hung off their buttons in place, so the list's
scroller cut a menu opened near its edge (a row's Copy id was half drawn). They are now ui-kit's Menu, the popover the
thread row's ⋯ and the context card's places use: placed against its button, flipped or shifted to stay inside the
window.

| File                       | Viewport       | Scheme | Fixture                                                                       | Steps                                                          | `--expect`                         |
| -------------------------- | -------------- | ------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------- |
| `desktop-01-row-menu.png`  | 1280×800       | light  | scratch dev app on a jj repo holding the 182-line open-work ledger and a plan | Open Workstreams, scroll the list half way, the last row's `…` | Copy id whole, over the list's end |
| `desktop-02-lane-menu.png` | 1280×800       | light  | same                                                                          | Board, the Queued lane's cards scrolled, its `…`               | the lane's hint and its verb       |
| `phone-01-header-menu.png` | 390×844, touch | light  | same                                                                          | the header's `…`                                               | Refresh, 44 px                     |
| `phone-02-lane-menu.png`   | 390×844, touch | light  | same                                                                          | Board, the Queued lane's `…`                                   | whole inside the window, 44 px     |

All from `NOTRECODE_SCREENSHOTS=1 ./node_modules/.bin/vitest run --project system plugins/workstream/test/work-menus.system.test.ts`
(scripted model, no tokens), 2026-12-13, `main@origin` 7d6a515d plus this change.
