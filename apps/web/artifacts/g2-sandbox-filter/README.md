# The scene viewer's way out: captures

The standalone viewer (`apps/web/sandbox/viewer.ts`) cropped a 390 page to the scene it names, and its filter redrew the
whole page. So a phone scene link hid the list with nothing to reopen it, and one keystroke in the filter dropped the
field the person was typing into, along with the mounted island. Both are now the page's own state: a pill pinned over
the scene opens the list in place (the link still names the scene), and a keystroke replaces only the rows.

Proven by `apps/web/test/sandbox-filter.system.test.ts`, which times out waiting for `#scene-back` and finds 49 stale
rows before the fix. These are the same two states on the standalone viewer (`node --run sandbox`), served on a loopback
port with no kernel and no tokens: every scene answers from its own fixtures.

| File                       | Viewport | Scheme | Link                                                  | Actions                                | Settled on                                                  |
| -------------------------- | -------- | ------ | ----------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------- |
| `phone-scene-light.png`    | 390×844  | light  | `/?scene=backlog-phone&viewport=390&scheme=light`     | none                                   | the island mounted, the pill over its corner                |
| `phone-scene-dark.png`     | 390×844  | dark   | `/?scene=backlog-phone&viewport=390&scheme=dark`      | none                                   | the same                                                    |
| `phone-list-light.png`     | 390×844  | light  | the same, then the pill                               | press `Back to scenes`                 | the list, 49 rows, the link untouched                       |
| `phone-list-dark.png`      | 390×844  | dark   | the same, then the pill                               | the same                               | the same                                                    |
| `filter-light-desktop.png` | 1280×800 | light  | `/?scene=health-populated&viewport=1280&scheme=light` | type `zzz-no-such-scene` in the filter | no rows; the input keeps its focus and the island its mount |
| `filter-dark-desktop.png`  | 1280×800 | dark   | the same, dark                                        | the same                               | the same                                                    |

Measured in the same run, per scheme:

- the pill's box is `127.8 × 44` at `(12, 788)`, the 44 px a phone target needs, and it sits outside `#scene-frame`, so a
  picture clipped to the island is still the island;
- pressing it leaves the address at `/?scene=backlog-phone&viewport=390&…` and shows 49 rows; choosing a row closes the
  list;
- typing a no-match query leaves 0 rows with `document.activeElement` still `#scene-search`, and clearing restores every
  row with the same island node (marked before the keystroke) still in the frame.

Keyboard: on the phone page, Tab walks the scene's own controls (`backlog-new` … `backlog-card-d4v7`) and then `scene-back`;
Enter opens the list. Nothing here is mouse-only.

Shot on a linux host (vibe-linux) with Playwright's Chromium at the two viewports, light and dark, against one
`node apps/web/sandbox/main.ts` instance. No provider credentials, no scratch home and no live installation are involved.

Full-screen islands (Backlog's phone board is `position: fixed`, 390 × 844) leave the viewer no room above the scene, so
the pill is the only viewer chrome drawn over an island's own box: a scene capture for such a plugin would show it if it
were re-recorded. The seven in-flow phone islands end above `y = 788`, so their pictures are untouched. Reported, not
hidden: the canonical captures were not re-recorded here, and none of the standing assertions changed.
