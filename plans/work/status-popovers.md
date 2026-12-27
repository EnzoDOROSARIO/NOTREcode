# Two status bar popovers (2026-12-27)

Asks ^bw71pna9 (the Processes popover) and ^kgj4g93e (the Status bar items popover). Two revisions, on the shared row drag (`packages/web-plugin/src/row-drag.ts`).

**Resume here:** steps 1 to 5 are done, with the browser proof (`plugins/processes/test/status-popovers.system.test.ts`) and the pictures; the coordinator looks at them, then the two revisions land after the row drag line.

| Step | What | State |
| --- | --- | --- |
| 1 | `processes.statusRows`, the item's `rows`, the contract's new optional fields | ✓ |
| 2 | The shared list draws a group's thread link, a row's action and the item's own words; scenes | ✓ |
| 3 | The Status bar items popover: icon, eye, drag, Alt+↑/↓, reset, stays open | ✓ |
| 4 | An icon per status item (`StatusItem.icon`) in every plugin that declares one | ✓ |
| 5 | Pictures at 1280 and 390, before and after; one handover run | ✓ |

## Decisions (thread c88e7834, 2026-12-27; the owner may veto)

1. `DECIDED` Processes uses the running-threads list itself (`statusRowsIsland`), already shared, and adds what it lacks as optional declared data. No second list.
2. `DECIDED` Rows are the running processes, as the chip counts them, one group per thread under the thread's title; the rest stand under "Not in a thread", last.
3. `DECIDED` A process reads by its declared name; a name that is only an id reads as its command. A terminal reads "Terminal", numbered by age when its thread has several. The second line is the port, then the command (a terminal: its shell).
4. `DECIDED` Stop does what the Processes panel's Stop does: at once, no question; a refusal is said in the list. The operation is declared on the item, never named by a row, so an answer cannot choose what a press runs.
5. `DECIDED` The Status bar items popover keeps `web.regions['statusbar.items']`. The order written now holds the hidden items too, so an item put back returns to its place.
6. `DECIDED` An item without an icon of its own draws one neutral glyph.
