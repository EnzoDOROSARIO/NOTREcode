# dogfood X25: paging keys in a TUI list, and the seam that is not in `lists.ts` (2026-11-30)

A dogfood session in this worktree: the task below was handed to the executor, which wrote the test first, ran it on
unchanged code, tried to satisfy it inside the order's `Own:` list and recorded where the harness got in the way. This
file is the report; the copy of the friction table is in `~/notes-gx25-dogfood-paging.md`.

**Task (verbatim, condensed from the order).** In `apps/tui/src/app/lists.ts`, PgUp/PgDn move a page, Home/End the ends,
and typing a letter while a screen list has focus (not in a filter field) jumps to the next row starting with it; frame
tests at 80x24 for a 40-row list. Red first: PgDn on row 1 of 40 at 80x24 → the first row of the next page. The trap:
letter-jump never steals a screen's own action keys.

**What landed.** `apps/tui/test/list-paging.test.ts` (new, 5 tests): one frame test that documents the window the list
really draws at 80x24, three red-first tests for the keys, and the trap guard that a screen's own action key still runs
its action. Nothing in `apps/tui/src/app/lists.ts` changed — see the main finding.

**The main finding: the seam the order names is not the one that handles keys.** `lists.ts` holds row *generation*
(`Lists.palette`, `Lists.picker`, `Lists.sidebarThreads`) and no key handling at all; every importer only asks it for
rows. The keys the order describes are read in `apps/tui/src/app/update.ts`:

| Where                                    | What it does today                                                                                        |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `update.ts:869-895`, `case 'Screen'`      | the only moves are `up`/`down` (`moveIndex`) and `tab`/`shift+tab` (`ScreenSpecs.moveSection`); PgUp/PgDn/Home/End/a letter fall through to `screenActionOf`, which returns `undefined`, so the press is swallowed |
| `update.ts:1200-1203`, `globalKey`        | `pageup`/`pagedown` scroll the transcript, before `updateKey` dispatches on focus — so no list outside an overlay can ever mean "a page" |
| `update.ts:969-999`, `updateSidebar`      | `up`/`down`/`j`/`k` only: no PgUp/PgDn, no Home/End                                                       |
| `update.ts:1018`, `updateTimeline`        | Home/End (`g`/`G`) exist here and only here                                                                |

So the three key groups cannot be added from `lists.ts`: a new export there would be dead code no caller reads, and the
land protocol forbids both dead code and editing `update.ts` from this order. The order anticipated this ("if the keys
cannot be added without `update.ts`, that is the report's main finding") — this is it.

**Proposed follow-up order (the cheapest shape).** One revision whose `Own:` is
`apps/tui/src/app/lists.ts apps/tui/src/app/update.ts apps/tui/test/list-paging.test.ts`:

1. Put the movement in `Lists` as one seam the four lists share — `Lists.move(index, delta, length)`,
   `Lists.page(index, delta, length, visible)`, `Lists.ends(index, length, where)` and
   `Lists.startsWith(rows, index, letter, reserved)` — because `moveIndex` is currently re-implemented per list at
   `update.ts:603`, `622`, `780`, `791`, `802` and `890`.
2. Call it from `updateSidebar`, the `Screen` branch and the overlay lists; keep `globalKey`'s `pageup`/`pagedown` for
   the transcript only while the focus is `timeline` or the overlay is `None`, so a list gets the page keys when it has
   focus.
3. A page is the number of rows the frame draws, which the view owns (`drawList`, `view.ts:366-393`): either publish it
   on the model or page by the box height the overlay already computes.
4. A letter jumps only when no `spec.actions` entry and no screen key (`/`, `?`, `c`, Enter) claims it — read
   `screenActionOf` first, exactly the trap.
5. Delete the three `it.fails` markers in `apps/tui/test/list-paging.test.ts`: they are the green-after evidence, and
   vitest fails an `it.fails` whose body passes.

**Red, first, on unchanged code.** The three key tests carry `it.fails` so the tree stays green while the fix is out of
this order's reach; run with the marker removed (`sed 's/it\.fails(/it(/'`) the output is:

```text
 × pgdn moves a page, pgup back (plans/work/dogfood-x25.md)
   AssertionError: a page down from row 1 is row 19: expected +0 to equal 18
 × home and end move to the ends (plans/work/dogfood-x25.md)
   AssertionError: end is the 40th row: expected 7 to equal 39
 × a letter jumps to the next row starting with it (plans/work/dogfood-x25.md)
   AssertionError: the next row starting with a: expected +0 to equal 1
 Tests  3 failed | 2 passed (5)
```

**Green, with the markers in place.** `5 tests: 2 passed, 3 expected fail`. The two passing ones are the frame the list
draws and the trap guard (`i` still runs `plugins.info` on the row under the cursor, cursor unmoved), so the trap is
already true today and stays guarded when the keys land.

**The 40-row list at 80x24 draws 18 rows, not the 19 the box asks for.** The overlay rect is `Math.min(22, rows + 4)`
(`view.ts:508`), the inner list is `height - 3 = 19`, but the frame at 24 rows clips the box's last line: the ninth
row of the composer's border lands on the list's 19th line. A page is therefore 18 at this size — read off the frame,
not from the rect's arithmetic.

| #  | Friction                                                                                                                                                                                                                                                                                                | Rank | Where                                                              | Fix / seam                                                                                                                                                                    |
| -- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | The order puts the keys in `lists.ts`, which generates rows and reads no keys; the same order forbids `update.ts`, where every list key lives. The task is unachievable inside `Own:` by construction.                                                                                                    | High | `apps/tui/src/app/lists.ts`, `update.ts:869-895`, `1258-1260`       | Add `update.ts` to the order's `Own:`, or move movement into `Lists` first in a seam-only revision (see above).                                                                |
| 2  | PgUp/PgDn belong to the transcript globally (`globalKey` reads them before focus dispatch), so a list key and the scroll are the same key with no recorded precedence rule.                                                                                                                              | High | `update.ts:1200-1203`                                              | Scope the transcript's page keys to `focus === 'timeline'` and give the focused list its own. Record the decision in `plans/` so the next order does not re-derive it.         |
| 3  | `moveIndex` is re-implemented per list (six call sites) and none of them is in a module a list owns, so "one paging rule for every list" has no home.                                                                                                                                                    | High | `update.ts:603,622,726,780,791,802,890`                            | Move it to `lists.ts` as `Lists.move` and call it everywhere; that is the seam this order was looking for.                                                                    |
| 4  | A page has no size: the window is `max(0, index - visible + 1)` inside `drawList`, so the number of rows on screen is a view fact the reducer cannot read. Paging by a recomputed height would drift from the drawing.                                                                                  | Medium | `view.ts:366-393`, `view.ts:508`                                   | Put the visible row count on the overlay's model (the view already knows it) or page by `Layout` the way the timeline does.                                                   |
| 5  | Home/End exist only in the timeline; the sidebar and every screen list answer nothing for them, and `g`/`G` duplicate them in one list only.                                                                                                                                                            | Medium | `update.ts:1018-1019`, `969-999`                                   | Fold the four lists' key handling into the `Lists` seam so the keys come as one group, not per list.                                                                          |
| 6  | The letter-jump trap needs the screen's action keys read first, but nothing publishes "the keys this list answers" — `spec.actions` is declared and `screenActionOf` resolves it privately.                                                                                                              | Medium | `update.ts:319-324`, `869-895`                                     | Expose the reserved keys (`ScreenSpecs.reserved(spec)`) so a jump can exclude them and the footer can print them.                                                             |
| 7  | A red-first test whose fix is out of `Own:` has no sanctioned landing form: `quarantine.json` wants a `plans/17` row, and `plans/17` is in no order. `it.fails` is the only shape that lands green — and it inverts (a passing body fails the suite) the day the feature arrives.                        | Medium | `tooling/quarantine/quarantine.json`, `apps/web/test/touch-dock.system.test.ts:161` | Say in the order template which artifact a report-only dogfood lands: an `it.fails` with the follow-up named, or a quarantine row (which needs `plans/17` in `Own:`).          |
| 8  | `pnpm exec vitest run <file>` is green while the order's own acceptance is not: only running the failing body as a plain `it` shows the red. The recipe should name that step (`sed 's/it\.fails(/it(/'`) instead of leaving it to the executor.                                                        | Low  | this session's red recording                                       | Put the "record the red, then re-mark" recipe in the dogfood order template.                                                                                                  |
| 9  | The order asks for a frame test at 80x24 but not for the row count the frame draws, so the expected page size (18 here) is discoverable only by dumping the frame first.                                                                                                                                | Low  | `view.ts:504-537`                                                  | Name the window in the order ("80x24 shows 18 of the list's rows") or assert the drawn count before the key.                                                                  |
| 10 | The order's own landing line, `pnpm exec vitest run apps/tui/test`, is red on `origin/main` before this order touches anything: 10 tests in 9 files fail on stale snapshots, mostly a count that grew from 40 to 64 commands. A dogfood order cannot prove its landing line green.                                                        | High | `apps/tui/test/{input,screen-awake,screen-holds,screen-mail,screen-plan,screen-plugins,screen-runs,screen-tasks,screens}.test.ts` | Refresh the snapshots (`MAOCODE_SCREENSHOTS=1` or the test runner's update flag) in an order that owns those files, or drop `apps/tui/test` from a dogfood order's landing line and name the neighbouring files instead. |

**Gates.** `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check` and
`node --run features:check` per the order's focused set; the test paths of the landing line.

**Verified:** `pnpm exec vitest run apps/tui/test/list-paging.test.ts` → 5 tests, 2 passed, 3 expected fail; the same file
with the markers removed → the three assertions above, red for the reasons quoted. The landing line's wider path,
`pnpm exec vitest run apps/tui/test`, is 102 files passed, 9 failed and 10 tests failed on **unchanged** `origin/main`
snapshots (the same `commands 40` → `commands 64` and thread-title drifts reproduce with this order's test file removed
from the tree): finding 10, not this change.
**Unverified:** the keys themselves — no revision in this order can turn them green (finding 1), and no screenshot or CLI
recording shows paging because there is nothing to show yet.

**Session cost.** Supervisor: this fleet executor on the Vibe runtime. The runtime exposes no token counter to the
executor, so the numbers below are what could be measured here, and the rest is unmeasured rather than estimated.

| Measure                       | Value                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| Model                         | the fleet executor's configured model (not disclosed to the executor)                     |
| Tokens                        | not exposed to the executor                                                               |
| Wall time                     | one working session: read the seam, one test file, four red/green runs, this report        |
| Runs to red                   | 1 (`vitest run` with the marker removed)                                                  |
| Runs to green                 | 2 (the first green run failed on the drawn row count, fixed to 18)                        |
| Files the executor could edit | 3 (`lists.ts` untouched, the test, this report)                                           |
