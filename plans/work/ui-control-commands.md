# ui-control chunks 2–7: the web and the TUI drive their actions through commands

`MUST`. Golden rule 12: every UI action is a typed, Schema-described command; keys, clicks and palette rows are bindings
to it; WebMCP, the TUI MCP, replay and tests drive the same command. Chunk 1 (`packages/ui-control`, branch
`ui-control/c1`) is the contract, the conformance kit and the in-memory reference controller. This plan is the catalogue
and the binding table the two real surfaces land, chunk by chunk.

## What exists before this plan

| Surface | Declared actions today                                        | Channel today                                        |
| ------- | ------------------------------------------------------------- | ---------------------------------------------------- |
| web     | `apps/web/src/web/shell-actions.ts` (`ShellAction`)            | palette rows + `page.<name>` WebMCP tools             |
| TUI     | `apps/tui/src/app/actions.ts` (`TuiActions`)                   | palette rows + keys + `tui.call` over the TUI MCP     |

Both are already one declaration per action, and both already refuse a decision an agent may not take. What neither has
is the frame (a `UiSnapshot`), a command id (`area.verb`, the shape `defineUiCommand` validates), or `settled()` — so a
driver still guesses when a click has landed.

## Chunks, in order, disjoint files

| Chunk | Lands                                                                                     | Files                                                                                            |
| ----- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 2     | the page as a frame: place, overlays, focus, rows, `composerLength`; never the draft      | `apps/web/src/web/ui-control/snapshot.ts`, `apps/web/test/ui-control-snapshot.test.ts`            |
| 3     | the page's command catalogue and the binding table (keys, palette rows, island rows)       | `apps/web/src/web/ui-control/commands.ts`, `apps/web/test/ui-control-commands.test.ts`            |
| 4     | `UiController` over the shell: decode, authority, `when`, dispatch, revision, `settled()` | `apps/web/src/web/ui-control/controller.ts`, `apps/web/src/web/ui-control/controller.test.ts`      |
| 5     | the palette and `page.*` drive the controller, not `shellActions` directly                | `apps/web/src/web/page-actions.ts`, `apps/web/src/web/main.ts`, `apps/web/test/page-actions.*`     |
| 6     | the terminal as a frame and as a controller, `tui.tools`/`tui.call` over it                | `apps/tui/src/app/ui-control.ts`, `apps/tui/src/pairing.ts`, `apps/tui/test/ui-control.test.ts`     |

Each chunk lands one commit, its own test, and no shared file with the chunk before it.

## The web command catalogue

The id is `page.<action name>`, which is also the WebMCP tool's name: one vocabulary in a log, a tool call and a test.
`authority` follows `webmcpLocal` — an action registered as a page tool is what an agent may run; every other action
decides something a person answers, and is `human`.

| Id                             | Authority | `when` (read from the frame)          | affects                            |
| ------------------------------ | --------- | ------------------------------------- | ---------------------------------- |
| `page.thread.new`              | any       | —                                     | `place`, `items.tabs`              |
| `page.thread.open`             | any       | —                                     | `place`, `items.tabs`              |
| `page.picker.open`             | any       | a thread tab holds the keyboard       | `overlays`                         |
| `page.settings.open`           | any       | —                                     | `overlays`                         |
| `page.settings.tab`            | any       | —                                     | `overlays`, `items.tabs`           |
| `page.settings.profiles`       | any       | —                                     | `overlays`                         |
| `page.settings.section`        | any       | —                                     | `overlays`                         |
| `page.approval.approve`        | human     | an `approvals` row                    | `items.approvals`                  |
| `page.approval.reject`         | human     | an `approvals` row                    | `items.approvals`                  |
| `page.review.accept`           | human     | a `reviews` row                       | `items.reviews`                    |
| `page.review.requestchanges`   | human     | a `reviews` row                       | `items.reviews`                    |
| `page.review.reject`           | human     | a `reviews` row                       | `items.reviews`                    |
| `page.composer.type`           | any       | a thread tab holds the keyboard        | `composer.length`                  |
| `page.composer.starter`        | any       | a `starters` row                      | `composer.length`                  |
| `page.composer.send`           | human     | —                                     | `composer.length`, `items.runs`    |
| `page.composer.pickfiles`      | human     | a thread tab holds the keyboard        | `items.attachments`                |
| `page.composer.attach`         | any       | a thread tab holds the keyboard        | `items.attachments`                |
| `page.composer.removeattachment`| any      | an `attachments` row                 | `items.attachments`                |
| `page.budget.resume`           | human     | —                                     | `items.runs`                       |
| `page.wake.open`               | human     | a thread tab holds the keyboard        | `overlays`                         |
| `page.run.interrupt`           | human     | a `runs` row                          | `items.runs`                       |
| `page.theme.choose`            | human     | —                                     | `theme`                            |
| `page.zen.toggle`              | any       | —                                     | `layout.zen`                       |
| `page.panel.open`              | any       | —                                     | `layout.panels`                    |
| `page.palette.open`            | any       | —                                     | `overlays`                         |
| `page.palette.tool`            | human     | —                                     | `overlays`                         |
| `page.overlays.dismiss`        | any       | an overlay is open                    | `overlays`                         |
| `page.menu.toggle`             | any       | —                                     | `overlays`                         |
| `page.shortcuts.open`          | any       | —                                     | `overlays`                         |

Three action names lost their camel case in chunk 3 (`composer.pickfiles`, `composer.removeattachment`,
`review.requestchanges`) so that the tool name, the palette row and the command id are one string: a contract that spells
an id `area.verb` cannot carry a capital, and two names for one action is how a driver drifts from the person.

**Two counters, two names.** `DECIDED` (2026-11-28). An answer from a paired page carries two numbers: the frame's
`revision` (`UiSnapshot`, the commands the controller applied) and the page's render clock (the frames it has seen, what
`page.wait` waits on). Landing both as `revision` read as one number in one JSON object, and a driver that compared the
render clock with a frame revision would wait for an update that had already happened. The render counter is
`renderRevision` in `page.state`, in `PageAccessibilitySnapshot`, in `page.wait`'s input and answer, and in every doc;
`frame.revision` keeps its name. `page.wait`'s old `after` field was removed on 2026-12-04 (pre-release rule: no aliases).
Tests: `plugins/webmcp/test/reads.test.ts` (`the render counter a page answers`), `apps/web/test/page-reads.system.test.ts`.

## The binding table

| Binding                                        | Command                                                  |
| ---------------------------------------------- | -------------------------------------------------------- |
| `Mod+K` outside a field                        | `page.palette.open`                                      |
| `Escape` with an overlay open                  | `page.overlays.dismiss`                                  |
| `Escape` with the phone drawer open            | `page.menu.toggle`                                       |
| palette row `action:<name>[:<key>]`            | `page.<name>` with the row's input                        |
| palette row `action:island.<id>` (panel view)  | `page.panel.open` with `{ kind: <id> }`                   |
| palette row `action:island.<id>` (Settings)    | `page.settings.section` with `{ section: 'island:<id>' }` |
| the Send button, Enter in the composer         | `page.composer.send`                                     |
| the review card's Accept / Request changes / Reject | `page.review.accept` / `.requestchanges` / `.reject` |
| the run card's Stop                            | `page.run.interrupt`                                     |

A generated island row is a binding, not a command: a driver sees one `page.panel.open` per verb and names the panel it
wants, so a plugin that registers a kind needs no new command id.

## Human-only decisions (left human, never faked)

1. `page.approval.approve` / `.reject` — a parked tool call.
2. `page.review.accept` / `.requestchanges` / `.reject` — a verdict on a diff.
3. `page.composer.send` — sending words as the user.
4. `page.composer.pickfiles` — the file chooser belongs to the browser.
5. `page.run.interrupt` and `page.budget.resume` — ending a run, spending past a budget.
6. `page.theme.choose`, `page.palette.tool` — a preference and a form for the person to fill.
7. TUI: `approve`, `reject`, `steer-now`, `interrupt`, `quit`, `pairing` stay palette rows a person presses
   (`apps/tui/src/app/actions.ts` refuses them by name), and are not commands.

## Deferred (recorded, not silently dropped)

1. **Island state in the frame.** `UiSnapshot.islands` stays `{}` on the web until the Effect UI migration
   (`plans/30-effect-ui.md`) gives each island an id-addressed state; a driver reads the layout from the layout actions.
2. **Replay adapter.** `records()` is written by both controllers and proven by the conformance kit's
   `records one entry per call`, but the file-backed replay driver (`@maocode/replay`) is a later chunk.
3. **Budgets in the frame.** A budget that holds runs is not a row: `budgets.status` already lists them, and the frame
   says nothing it cannot see on screen.

## Resume here

Chunks 2-6 are landed, each with its test and its gates:

| Chunk | What it landed                                                                                                              | Test                                                                     |
| ----- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 2     | `WebCommands`' frame: `apps/web/src/web/ui-control/snapshot.ts`                                                              | `apps/web/test/ui-control-snapshot.test.ts`                              |
| 3     | the catalogue and the binding table: `apps/web/src/web/ui-control/commands.ts`                                               | `apps/web/test/ui-control-commands.test.ts`                              |
| 4     | the page's `UiController`: `apps/web/src/web/ui-control/controller.ts`                                                       | `apps/web/test/ui-control-controller.test.ts` (nine conformance checks)  |
| 5     | `page.*` tools generated from the catalogue and run through the controller: `apps/web/src/web/page-actions.ts`, `apps/web/src/web/page-agent.ts` | the same commands test, `registers a page tool exactly…`; `apps/web/test/webmcp-commands.system.test.ts` (browser) |
| 6     | the terminal's frame, catalogue and controller: `apps/tui/src/app/ui-control.ts`                                             | `apps/tui/test/ui-control.test.ts` (nine conformance checks, one each)   |

Chunk 5's second half (2026-11-29): a `page.<name>` tool call now runs through the page's `UiController` rather than the
action's Messages, so an agent's call decodes the command's input, passes `permits` and `allows` on the current frame, and
bumps one revision -- and `page.state` (and every page action's answer) carries that frame as `frame`
(`UiSnapshot`: place, overlays, focus, items, `composerLength`, revision, never the draft), so a driver reads the resulting
UI state as data instead of a second opinion. A command the frame does not permit answers `isError` with the controller's
message and hint, which names `commands()`. Layout actions (`page.layout.*`, `@maocode/docklayout`) keep their own path.

What is left, recorded in [plans/31-deferred.md](../31-deferred.md#ui-control-adapters-chunks-2-7): the palette and the keys
dispatching through `run` in `main.ts`, `tui.tools`/`tui.call` answered by `TuiControl.make` in `pairing.ts`, the
file-backed replay driver, and island state in the frame.
