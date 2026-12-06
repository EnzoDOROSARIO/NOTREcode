# Plugin UI kit and slot system: review and slices (owner r15 items 3, 4)

Status: plan, 2026-12-04. Read-only review of `main@origin` (`ronulxwm`), then mechanical slices. Complements
[plugin-ui](plugin-ui.md) (which added the contribution kinds and the `Island` seam); this one is about how much a plugin
author gets for free once inside a slot, and what repeats across plugins.

Owner ask: the component library exposed to plugins (`@maocode/web-plugin`, `@effect/ui-kit`) must be rich enough; a
plugin can declare components for others; components repeated across plugins move into the library. Review the slot
system: how fast can a plugin render something in any slot with 0, 1 or many contributors (ordering, overflow, replace,
empty, loading); what is missing or awkward.

## 1. Findings

### 1.1 Slots: the mechanism is sound, the catalog is missing

1. **No slot catalog.** `knownSlots` (`packages/runtime-contracts/src/ui.ts:21-34`) has no importer and is stale: it lists
   12 names, two of which (`sidebar.sections`, `palette.actions`) are drawn, and misses the ones plugins fill most:
   `thread.composer.dock` (8 items), `timeline.tool.meta` (5), `shell.rail-foot` (5), `thread.row.badges` (3),
   `timeline.turn.footer`, `timeline.rail.meta`, `timeline.message.meta`, `settings.sections`, every `shell.*` region
   (`apps/web/src/web/shell/regions.ts:41-53`) and every `thread.*` region (`apps/web/src/web/shell/thread/thread-regions.ts:15-43`).
   The author guide repeats the stale list (`docs/guide/plugin-author.md:151-155`). An author learns a slot exists by
   grepping `apps/web`.
2. **A slot's params are undeclared.** What an item receives as `IslandParams` is only in the host's call site:
   `{ threadId, callId }` for `timeline.card:<tool>` (`apps/web/src/web/views/timeline-component.ts:981`), `{ threadId }`
   for the header (`apps/web/src/web/shell/shell-view.ts:315`), `{}` for the status bar. Nothing types or documents it.
3. **Three hosts draw slots three ways.** `packages/docklayout/src/ui/view.ts:2029-2072` (`slotView`: overflow `⋯` menu,
   `loading` text), `apps/web/src/web/shell/regions.ts:156-180` (core items, command items, user `arranged` order) and
   `apps/web/src/web/effect-ui/slot-items.ts:67-96` (timeline and thread list: no overflow, no loading, and a failure is
   bare text `"<id> could not load: …"`, line 92, unstyled, not `PanelParts.error`).
4. **Overflow is hard-coded per slot in the shell.** Only `thread.header.actions` folds (`apps/web/src/web/shell/shell-layout.ts:63-69`);
   a plugin declaring a slot cannot say it folds.
5. **Ordering and replace are good** (`packages/docklayout/src/order.ts`: deterministic topo sort by `before`/`after`, ties
   by `rank` then id; `replace` inherits rank and order; tested in `packages/docklayout/test/resolve-slot.test.ts`), but the
   diagnostics it computes (unknown target, contested replace, cycle) are never shown anywhere (`order.ts:50-51` "a later
   slice surfaces these"; no reader outside the file). A plugin whose `after: ['x']` names nothing is silently unordered.
6. **0 contributors:** fine. `filled()` (`shell-view.ts:116`) hides the sidebar, status and palette containers.
   **An item with nothing to say** still costs a chunk load and a read: keep-awake loads, reads, then draws `h.span([])`
   (`plugins/keep-awake/src/ui/chip.ts:131`) inside a wrapper `div` per item (`view.ts:2041`, `slot-items.ts:79`). No
   data-only visibility condition exists (VS Code's `when`, the `PanelBadge` query shape already in `ui.ts:93-99`).
7. **A plugin cannot host a slot.** `ui.ts:11-12` promises "a plugin can declare a slot of its own and others can fill
   it", but the only host a component can call, `slotItems`, lives in `apps/web` (`slot-items.ts:67`) and is not exported
   by `@maocode/web-plugin`; no plugin draws a slot today (`rg "slotItems\(" plugins` → none).
8. **Adding a bundled island is five edits:** the component file, a `package.json` export, a `ui-metadata.ts` entry, the
   `contributeUi` hunk and `node --run regen` (`apps/web/src/web/plugin-islands.gen.ts`). A no-code `Command` item
   (`ui.ts:59-63`) is one entry, but only `shell.rail-foot` and the phone menu draw command items.
9. Minor: the `PageCommand` doc comment sits above `MentionSource` (`ui.ts:358-371`); the author guide's island example
   has a broken fence (`plugin-author.md:186-223`, the code is outside the block).

### 1.2 The library: classes exist, parts do not

`@maocode/web-plugin` exports 25 subpaths; `PanelParts` has six functions (`header`, `empty`, `error`, `unknown`,
`loading`, `segmented`, `packages/web-plugin/src/panel.ts:461-560`) over ~45 class strings (`panelClasses`, `panel.ts:122-388`).
Plugins use `header` 37×, `empty` 32×, `error` 30×, `segmented` once. `@effect/ui-kit` ships Switch, Tabs, ToggleGroup,
Toolbar, Input, Field, RadioGroup, Meter, Progress, Collapsible, Toast, VirtualList; plugins import only `Button` (60),
`Menu` (14), `PreviewCard`, `Popover`, `Tooltip`, `Dialog`.

Repeated across `plugins/*/src/ui` (55 dirs, 40,790 lines):

| Pattern | Copies | Evidence | Library today |
| --- | --- | --- | --- |
| Segmented / pressed-toggle group | 14 files | `invites/src/ui/invite.ts:423`, `team/src/ui/team.ts:798`, `observability/src/ui/usage.ts:255`, `workspace-jj/src/ui/vcs-history.ts:986`, `pools/src/ui/pools.ts:190` | `PanelParts.segmented` (1 user) |
| Search box | 11 files, 4 on `panelClasses.search` | `skills/src/ui/skills.ts:476`, `memory/src/ui/memory.ts:371`, `runs/src/ui/runs.ts:269`, `policies/src/ui/policies.ts:336` | class only |
| Switch (`role=switch`) | 5 | `agents/src/ui/agents.ts:822`, `ai-accounts/src/ui/parts.ts:350`, `ai-accounts/src/ui/status.ts:818`, `inbox/src/ui/push.ts:199`, `webmcp/src/ui/settings.ts:117` | none (ui-kit `Switch` unused) |
| Tabs (`role=tablist`) | 4 | `agents/src/ui/agents.ts:1266`, `ai-accounts/src/ui/panel-detail.ts:110`, `inbox/src/ui/bell.ts:428`, `portals/src/ui/portals.ts:501` | none (ui-kit `Tabs` unused) |
| Status-bar chip (20 px) + popover | 13 files define a 20 px chip; 4 a local popover | `keep-awake/src/ui/chip.ts:51-93`, `watchtower/src/ui/chip.ts`, `plugin-manager/src/ui/update-chip.ts`, `ai-accounts/src/ui/status.ts` | `header-chip` covers the 28 px header only |
| Status dot | 7 | `team/src/ui/team.ts:392`, `processes/src/ui/processes.ts:164`, `agent-presets/src/ui/tools.ts:151`, `ai-accounts/src/ui/parts.ts:173` | `unknownDot` only |
| Key/value list (`dl`) | 3 | `plugin-manager/src/ui/update.ts` (7), `ai-accounts/src/ui/panel-detail.ts`, `processes/src/ui/processes.ts` | none |
| Local `row*`/`list*` classes | 62 / 27 files | e.g. `backlog/src/ui/board.ts`, `spaces/src/ui/spaces.ts` | `panelClasses.row`, no `PanelParts.row` |
| "5m ago" | 3 divergent texts: `now`/`5m ago`, `just now`/`5m ago`, `just now`/`5 min ago`/`5 h ago` | `agents/src/ui/agents.ts:65`, `ai-accounts/src/ui/status.ts:257`, `plugin-manager/src/ui/update.ts:124` | `relativeTime` (`5m`, no suffix; 1 user) |
| `plural` | 4 | `agents.ts:62`, `self-improve/src/ui/improve.ts:233`, `reviews/src/ui/diff-stat.ts:77`, `plugin-manager/src/ui/update.ts:121` | none |
| `copyText` | 1 reimplementation | `invites/src/ui/invite.ts:200` | `@maocode/web-plugin/clipboard` |

**Cross-plugin components: none.** Plugins import each other's `contracts` only (`agents.ts:4-7`, `budgets/src/ui/chip.ts:4`);
no plugin exports a part another plugin draws, and with no slot host for plugins (1.1.7) the runtime path is shut too.

### 1.3 References (rule 9)

1. **dshfiles `@dshfiles/plugin-ui`** (`~/dev/dshfiles/plugins/@dshfiles/plugin-ui/src/components/ui/`): ~50 parts on
   shadcn (switch, tabs, toggle-group, search-input, status-dot, empty, item, page-header, field, kbd, skeleton, spinner,
   evidence-well, attention-badge) plus `entity-row`, `live-elapsed`, `load-error`, `work-status`; 74 plugins depend on it,
   and `@dshfiles/component-gallery` draws every part in every state. Take: the part list, `entity-row`, the gallery.
2. **VS Code contribution points**: a fixed catalog of menu/view ids documented in one place, `when` clauses as data,
   `group@order` ordering, status bar `alignment` + `priority`. Take: the catalog and data-only `when`.
3. **Raycast `@raycast/api`**: a closed set (`List`, `List.Item` with `accessories`, `Detail`, `Form`, `ActionPanel`,
   `List.EmptyView`, `isLoading` on the container). Take: loading and empty belong to the container, and an item's right
   side is typed accessories (text, date, tag, icon) instead of free markup.

## 2. Slices, ranked by user value

Each: files touched (disjoint unless noted), the test that fails first, proof. Gates per `00-rules.md` item 6.

### S1. Slot catalog as data (§3)
Files: `packages/runtime-contracts/src/ui.ts` (replace dead `knownSlots` with `slotCatalog`: name, params, one line),
new `apps/web/test/slot-catalog.test.ts`, `docs/guide/plugin-author.md` (§4b list + fence).
Red first: the test collects every slot the shell draws (`ShellRegions`, `ThreadRegions`, `shellSlots`, `slot:` literals
in `apps/web/src`) and every slot a first-party plugin fills (`slot:` literals in `plugins/*/src`), and fails while one is
missing from the catalog (on main: `thread.composer.dock`, `timeline.tool.meta`, …). Proof: test green; guide lists the catalog.

### S2. Status-bar chip and popover parts
Files: new `packages/web-plugin/src/status-chip.ts` (+ export), `plugins/{keep-awake,watchtower,plugin-manager,budgets}/src/ui/*chip*.ts`.
`statusChip` classes (20 px quiet segment, `header-chip`'s sibling) and `statusPopover` (above the row, 8 px radius,
viewport-bounded). Red first: `packages/web-plugin/test/status-chip.test.ts` asserts the four chips draw `statusChip.chip`
(import their `NoDeps` components, render with `@effect/ui` test renderer as `keep-awake/test/chip.effect.test.ts` does).
Proof: desktop + phone screenshots of the status row, before/after identical height.

### S3. Form controls: switch and search
Files: `packages/web-plugin/src/panel.ts` (`PanelParts.switch`, `PanelParts.search`), the 5 switch and 7 non-shared search
files from §1.2. Build on ui-kit `Switch` only if its DOM keeps `role=switch` + 44 px phone target; otherwise class parts.
Red first: `packages/web-plugin/test/panel-parts.test.ts` (new) for `role`, `aria-checked`, label, `type=search`; then
each migrated plugin's existing test stays green. Proof: Settings › Notifications and Skills screenshots.

### S4. A slot host plugins can call
Files: move `apps/web/src/web/effect-ui/slot-items.ts` to `packages/web-plugin/src/slot.ts` (registry passed in through a
`SlotRegistry` service the page provides), re-export for `apps/web`; failure draws `PanelParts.unknown`-style text with
the plugin's name; no wrapper when the item draws nothing. Red first: `apps/web/test/plugin-slot-host.effect.test.ts`: an
island of fixture plugin A hosts `a.extra`, fixture plugin B fills it, B's item draws inside A. Proof: the test.

### S5. Typed helpers and the 10-line example
Files: new `packages/web-plugin/src/slot-item.ts` (`slotItem({ plugin, slot, id, title, module, rank? })` →
`SlotItem` with `Island` source; `staticIsland(name, view)` → `IslandModule` with an empty model), `docs/guide/hello-panel/`.
Red first: `docs/guide/hello-panel/test/ui.test.ts` gains the §4 example and fails until the helpers exist.

### S6. Rows, key/value, status dot
Files: `panel.ts` (`PanelParts.list`, `PanelParts.row` with Raycast-style `accessories: [{ text } | { time } | { chip, tone }]`,
`PanelParts.facts` for `dl`, `PanelParts.dot({ tone })`), then `plugin-manager/src/ui/update.ts`, `processes/src/ui/processes.ts`,
`ai-accounts/src/ui/panel-detail.ts`, `team/src/ui/team.ts`. Red first: `panel-parts.test.ts` cases. One plugin per revision after the parts land.

### S7. Declared slot policy: overflow and `when`
Files: `ui.ts` (`slotCatalog` gains `overflow: { wide, phone, label }`; `SlotItem.when`: a `PanelBadge`-shaped query whose
zero/empty answer skips the item without loading its chunk), `packages/docklayout/src/ui/view.ts` (`slotView` reads the
catalog), `apps/web/src/web/shell/shell-layout.ts` (delete `overflowing`). Red first: `packages/docklayout/test/ui-slots.test.ts`
case "an item whose `when` reads 0 loads no body". Proof: keep-awake idle loads no chunk (network panel, one screenshot).

### S8. `ui.slots` query and visible diagnostics
Files: `ui.ts` (`uiSlots` op: catalog + each slot's resolved order + `resolveSlot` diagnostics), its impl in the layout
plugin, `mao ui slots`, Settings › Plugins row warning. Pinned lists per `00-rules.md` item 8. Red first: a
`packages/docklayout/test/plugin.test.ts` case where `after: ['nope']` appears as `UnknownTarget`.

### S9. Text helpers
Files: `packages/web-plugin/src/relative-time.ts` (`ago` with DSH's `5m ago`/`just now`), new `plural.ts`; delete the 3 `ago`,
4 `plural` and `invites` `copyText`. Red first: `packages/web-plugin/test/relative-time.test.ts`. Owner picks the wording (§5.2).

### S10. Tabs and segmented on one part
Files: `panel.ts` (`PanelParts.tabs`, `segmented` keyboard arrows), the 4 tablist and 14 segmented files, two per revision.

### S11. Component gallery panel
Files: new `plugins/ui-gallery/**` (off by default): one panel drawing every `PanelParts` part in each state, with a
desktop + phone screenshot test (`MAOCODE_SCREENSHOTS=1`). The library's proof page, after dshfiles' component-gallery.

### S12. Cross-plugin parts (needs owner decision §5.1)
Proposal: a plugin may export `./ui-parts` (pure view functions + classes, no `KernelClient`); a second plugin using it
declares the dependency; a part used by two plugins moves into `@maocode/web-plugin` (rule of two). Runtime sharing is S4's
slot host. A `tooling/` check refuses a `ui-parts` module importing `@maocode/web-plugin/client`.

## 3. S1, implemented in the revision on top of this plan

`slotCatalog` replaces `knownSlots`; `apps/web/test/slot-catalog.test.ts` scans the shell's slot names and every
first-party `slot:` literal and requires each in the catalog (a `<area>:<x>` name matches its `<area>:<…>` template). The
author guide lists the catalog. Evidence in the revision description.

## 4. "Add a component to a slot in 10 lines" (works after S2 + S5)

```ts
// plugins/hello/src/ui/chip.ts
import { staticIsland } from '@maocode/web-plugin/slot-item'
import { statusChip } from '@maocode/web-plugin/status-chip'
export default staticIsland('HelloChip', h => h.span.class(statusChip.chip).children('Hello'))

// plugins/hello/src/plugin.ts, inside setup: (+ "./ui/chip": "./src/ui/chip.ts" in package.json exports, then node --run regen)
contributeUi({
  plugin: 'hello',
  entries: [slotItem({ plugin: 'hello', slot: 'statusbar.items', id: 'hello.chip', title: 'Hello', module: '@maocode/hello/ui/chip' })],
})
```

Today the same needs ~40 lines: an `Html.component` with model, message and events schemas, an `IslandModule` default
export, a hand-written 20 px chip class, and the eight-field `SlotItem` literal (`plugins/keep-awake/src/ui-metadata.ts`).

## 5. Owner decisions

1. S12: allow plugin-to-plugin `ui-parts` imports, or only promote into `@maocode/web-plugin`?
2. S9: one "ago" wording for the app: `5m ago` + `just now` (DSH) — or keep the bare `5m` rows use?
3. S7: is a data-only `when` on a slot item wanted, or should each item keep hiding itself?

## 5a. Decisions (lead, 2026-12-04)

1. S12 `DECIDED`: a plugin may import another plugin's `./ui-parts` as an optional dependency, with a tested fallback
   when that plugin is off; a part that is generic, or used by three or more plugins, moves into `@maocode/web-plugin`.
2. S7 `DECIDED`: a slot item's `when` is data the shell evaluates (no chunk loads for an item whose `when` is false);
   items stop hiding themselves. Built 2026-12-05 as `SlotItem.when`: equality clauses over the slot's params
   (`packages/runtime-contracts/src/slot-when.ts`), evaluated by the page registry, the layout's `slotView` and the shell
   regions. Migrated: the timestamps stamps (`at` = `0`). Not migrated: the inbox row badge (it hides on `inPanel`
   but still marks the selected thread's notices read while hidden), and every item that hides on a query answer
   (keep-awake, watchtower, update chip, budgets): a query-shaped `when` (the `PanelBadge` shape) is the next slice.
   The `overflow` half of S7 is not built.
3. S9 `DECIDED`: one "ago" helper app-wide, DSH's `5m ago` / `just now`. Built as `TextKit.age`
   (`@maocode/runtime-contracts/text`, browser-safe, shared by CLI, TUI and web) rather than a web-only module; the
   timestamps plugin's own `Stamp.relative` was the last second helper and is gone (2026-12-05).
4. S11 `DECIDED` (lead for the owner, 2026-12-06): the UI kit panel (`qnoltkkl`) shows no live dock example: loading
   the dock view from any lazy chunk folded the thread view into the web entry (71 → 111 kB gz, measured); the page
   itself is the dock's example. `/?gallery` converges into the UI kit panel once its shell-only parts
   (`apps/web/src/web/ui/parts.ts`) move to `@maocode/web-plugin` (plans/31).

## 6. Do not touch

`plans/work/web-thread-ux.md`, `VISION.md` (the lead's); `packages/docklayout/src/order.ts` semantics (sound and tested).
