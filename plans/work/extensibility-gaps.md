# Extensibility gaps: the last seams between a built-in and a third-party plugin

Owner, 2026-12-06: "does maocode feel 100% configurable/extensible (operations, contributions, UI slots)?" The blind
three-seat review scored extensibility 7 / 6 / 7: operations with six phases, `explain`, the slot catalog and declared
contributions are strong; what is left is where a third-party plugin still cannot do what a built-in does. No existing plan
covers these together: [plugin-ui-kit-and-slots](plugin-ui-kit-and-slots.md) covers the component library and slot
policy (S1 catalog landed, S4 slot host, S7 overflow and `when`), [plugin-ui](plugin-ui.md) the contribution kinds, and
config-defined hooks and UI belong to [config-operations-plan](config-operations-plan.md) and
[config-islands-plan](config-islands-plan.md) (another developer's; not touched here). This plan links them and holds
the rest. Ranked order: [composability §5](composability.md#5-ranked-build-order-top-10-2026-12-06).

## 1. Review claims, verified (main `vsqqklou`, 2026-12-06)

| # | Claim (seat) | Verdict | Evidence |
| - | ------------ | ------- | -------- |
| 1 | Operations with phases, `explain` and a slot catalog of ~40 named slots plus open families (Opus, Flash) | ✓ | `packages/kernel/src/plan.ts`; `packages/runtime-contracts/src/ui.ts:37-110` (38 named entries; `<area>.<part>`, `timeline.card:<type>`, `markdown.code:<language>` families :13-21) |
| 2 | Web shell regions are not slots; nothing can replace or reorder core regions (Opus) | ✗ for the web | `apps/web/src/web/shell/regions.ts:18-24`: every shell region is a slot whose own content is one core item, so a plugin replaces (`replace`) or reorders (`before`/`after`) it; `shell.*` entries in `slotCatalog` (`ui.ts:38-47`). VISION 1.30 lags the code (edited by this review) |
| 3 | The shell decides where regions render (Sol) | ✓ | region placement is fixed in `apps/web/src/web/shell/shell-view.ts` / `shell-layout.ts`; a plugin fills a region, it cannot add or move one |
| 4 | TUI regions are not slots; pane geometry is hard-coded (all) | ✓ | `apps/tui/src/app/layout.ts:9-16` (`PanePolicy.resolve`, fixed starter and composer rows); screens come from `apps/tui/src/app/screens.gen.ts` |
| 5 | First-party UI uses `Builtin`/`Island` from generated maps; third parties get `Module` or `Frame` only (Opus) | ✓ partly | `ui.ts:121-124`; `Module` does work for panels and slot items (`packages/docklayout/src/ui/sources.ts:543-553`, read through `ui.module` and imported with the shared API), but it is not accepted for theme decorations (`theme-painter.ts:70-75`), TUI screens or CLI command handlers, gets no prefetch or shared chunks, and loads source text per open |
| 6 | Slots are plain strings with no per-slot contract type (Flash) | ✓ partly | `SlotName` is a pattern string (`ui.ts:22`); the catalog declares each slot's `params` names (`ui.ts:26-30`) but not their Schema, nor what events an item may emit |
| 7 | A third-party package must enter the distribution and regen tables (Flash) | ✓ for CLI/TUI/web maps | the five `.gen.ts` maps; composability D1/D5 |
| 8 | Settings panels are declarative only, no custom control (Flash) | ✗ | `ui.ts:616-617`: a setting control slot hands a plugin `{ setting, label, value }` and takes `IslandEvents.SettingChanged` |
| 9 | Config-only hooks and UI buttons are missing (Opus) | ✓ | VISION 2.24, 2.25 ○; owned by config-operations-plan and config-islands-plan |
| 10 | Bad slot items are debugged by reading generated tables; ordering diagnostics never shown (Flash; kit plan §1.1.5) | ✓ | `packages/docklayout/src/order.ts:50-51`; kit plan S8 owns `ui.slots` and visible diagnostics |

## 2. Decisions

| #   | Decision | Status |
| --- | -------- | ------ |
| X1  | **Region placement is a slot too.** The shell's frame becomes a small layout declaration (rail, sidebar, main, status, notices, overlays) that a `shell.frame` contribution may replace or extend with a new region; one replacement at a time, resolved like `impl` (strength or `overrides`), and safe mode always draws the default frame. | `PREFERRED` |
| X2  | **TUI regions as slots.** The TUI's panes (sidebar, thread, composer, status bar, overlays) become named slots with core items, resolved by the same `resolveSlot` order rules (`packages/docklayout/src/order.ts` is pure and portable); an item is a declared text/rows view the TUI paints (golden rule 16), with replace and reorder. Pane geometry stays the TUI's (`PanePolicy`), regions inside it become slots. | `PREFERRED` |
| X3  | **`Module` parity.** A `Module` source is accepted everywhere a `Builtin`/`Island` is: theme decorations (composability D5, themes-v2 T6), TUI screens (an installed plugin's declared screen module), CLI command handlers (cli-core-split packs). First-party code keeps the bundled fast path; a `Module` gets cached by content hash and prefetched on intent like a chunk. | `PREFERRED` |
| X4  | **Typed per-slot contracts.** Each `slotCatalog` entry carries a params Schema and the events an item may emit (`IslandEvents` subset), exported from `@maocode/runtime-contracts`; a `SlotItem` naming a catalogued slot is checked at contribution time, and a plugin declaring its own slot declares its Schema too. Unknown slots stay allowed (open families) but are reported by kit plan S8's `ui.slots`. | `PREFERRED` |
| X5  | **One proof per seam.** A fixture third-party plugin outside the workspace (`verification/fixtures/third-party-plugin/`) installs from a directory and contributes a panel, a slot item that replaces a core item, a theme with a decoration, a TUI screen and a CLI command, all through `Module` sources; a system test asserts each renders. This is the regression test for golden rule 1's "same public API as third-party code". | `PREFERRED` |
| X6  | Language-host (Python, Go) plugins contributing UI | `DEFERRED` ([31](../31-deferred.md)): they reach `Frame` through a served file today; a native island needs config-islands-plan U7's scripted islands first |

## 3. Performance gates

Floor in [composability §3](composability.md#3-performance-gates-todays-numbers-are-the-floor). X1 and X2 add one slot
resolution per frame region: the cached thread switch (25.9 ms floor, budget 50 ms) and the TUI frame
(`bench/tui-frame`, 15.8 ms at 5 000 messages) must not move; resolution is memoised per generation. X3 must not add a
fetch for first-party code (bundled map first).

## 4. Slices (failing-first)

| Slice | What | Fails first | Depends | State |
| ----- | ---- | ----------- | ------- | ----- |
| X4 | Params Schemas in `slotCatalog` | `apps/web/test/slot-catalog.test.ts`: a `SlotItem` on `thread.header.actions` whose island reads an undeclared param fails | — | open |
| X3a | `Module` decorations | shared with composability P8 / themes-v2 T6 | — | open |
| X5 | Third-party fixture plugin and its system test (panel and slot item first) | `verification/test/third-party-parity.system.test.ts` (cachyos) | — | open |
| X1 | `shell.frame` declaration and replacement | `apps/web/test/shell-frame.test.ts`: a fixture frame adds a region; safe mode ignores it | after r40 design lands | open |
| X2 | TUI region slots | `apps/tui/test/regions.test.ts`: a plugin item replaces the status bar's core item; `bench/tui-frame` unchanged | X4 | open |
| X3b | `Module` TUI screens and CLI handlers | the X5 fixture's screen and command | X5, cli-core-split C3 | open |

Resume here: nothing built; X4, X3a and X5 are independent.
