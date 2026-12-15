# Config-defined UI: slot items and islands without a plugin

Status: plan, nothing built (2026-12-05, owner ask round 31). Builds on
[config-operations-plan](config-operations-plan.md): the same scripts file, loader, trust, approval and history.
Owner decisions are the `OPEN` rows in §6.

## 1. Outcome

A person, or an agent they ask, adds small UI pieces from configuration, without a plugin:

1. **Data first (no code):** a button in a slot that calls operation X with fixed input; a status item showing one
   field of a query's answer, refreshed on an interval or an event; a small panel showing an operation's result; a
   form for an operation's input.
2. **Scripted islands second:** a TypeScript module with the same `IslandModule` contract first-party plugins use
   (`component` + `events`, Effect UI), running sandboxed: no credentials, no network, kernel calls only through the
   file's `calls` grants.

Every piece is a typed command or an operation's result (golden rule 12), works at 390 px with 44 px targets and by
keyboard, and is listed as data so the TUI, the palette and agents read what it does (golden rule 16).

## 2. What already exists

| Seam | Where | Use here |
| ---- | ----- | -------- |
| `SlotItem` with a `Command` source: no code, drawn by the page from `title`/`icon`, a press runs a `page.*` command | `packages/runtime-contracts/src/ui.ts:105-114`, `:452-471` | The button, as is |
| `PageCommand` with `run: Operation { operation, input }`, `{input.x}` / `{threadId}` templates, `authority`, palette rows | `ui.ts:253-276`, example `plugins/triggers/src/ui-metadata.ts:12-27` | What the button runs; the same command lands in the palette and WebMCP for free |
| `PanelKind` with `params`, `instanceKey`, `rail`, `newTab`, `badge` | `ui.ts:394-451` | The result panel and the form panel |
| `UiSource` `Frame`: a page from the plugin's folder in a sandboxed iframe reaching the kernel only by `postMessage`, filtered by the plugin's grants (`exposes` + `calls`) | `ui.ts:88-102`, `packages/docklayout/src/ui/sources.ts:13-216` (`granted`, `grantTable`, `FrameTheme`) | The sandbox for scripted islands; theme tokens already cross it |
| `IslandModule { component, events, urlParams? }`, `IslandParams`, `IslandInstance`, `IslandEvents` (`OpenPanel`, `TitleChanged`) | `packages/web-plugin/src/island.ts:6-86` | The contract a scripted island implements unchanged |
| Palette operation forms (generated from an operation's input Schema) | `apps/web/src/web/shell/palette-frame.ts` | The form panel's body |
| Panel instances keep their own state; two-instance test rule | AGENTS.md plugin rule 7 | Applies to the result panel |

The button needs **no contract change at all**: it is a `SlotItem` + a `PageCommand` a scripts file declares.

## 3. Research (adopt-from-reference + ask-rephrased)

URLs not fetched this session are marked ⚠.

| Item | Source | Verdict | Why | Lands |
| ---- | ------ | ------- | --- | ----- |
| Button card `tap_action: call-service` with fixed `service_data` | Home Assistant Lovelace ([dashboards](https://www.home-assistant.io/dashboards/) ⚠) | adopt | Exactly "button → operation with fixed input" | U1 |
| Entities / markdown cards showing a live value | Home Assistant | adapt | Our status item and result panel, generic rendering from the output Schema | U2 |
| Custom cards as web components loaded into the page | HA [custom cards](https://developers.home-assistant.io/docs/frontend/custom-ui/custom-card/) ⚠ | reject in-page | Code in the page reaches credentials; we run it in a `Frame` | U4 |
| `@raycast.refreshTime`, `mode: inline / compact / fullOutput`, `argumentN` | Raycast script commands ([repo](https://github.com/raycast/script-commands)) | adapt | `refresh: { every }` on a status item (with a floor), form from Schema instead of positional arguments | U2, U3 |
| `keybindings.json` / tasks: a command with fixed `args` | VS Code | adopt | Fixed `input` on the page command | U1 |
| Inline live query rendered as a table | Obsidian Dataview ([docs](https://blacksmithgu.github.io/obsidian-dataview/) ⚠) | adapt | Result panel over a query, generic table | U2 |
| Button → command | Obsidian Buttons plugin | adopt | Same as U1 | U1 |
| UI as JSON rendered by the host | Adaptive Cards, Slack Block Kit | defer | Our `UiContribution` data already covers the data path; a render-tree return type is the I3 alternative | I3 |
| Menubar items from Lua with full OS access | Hammerspoon | reject | No isolation | — |
| Panels in Workers/Val Town HTTP vals | Val Town, Cloudflare Workers | reject here | A web page per script is a parallel UI; the slot system is the one UI | — |

**Round 1** (no default, one Opus helper): declarative items `{ slot, kind, label, icon, action, input, refresh, view }`
validated by a Schema; forms generated from the input Schema; render the action's result with a generic renderer; no
user code in the page; if code ever runs, a sandboxed iframe with no network; agents propose, a person pins. Idea: a
panel's view is itself an operation returning render data, so the CLI, MCP and tests read what the person sees.

**Round 2** (our default shown: data items from existing contracts, then scripted islands in a `Frame`): the helper
kept the data path, and for scripted islands recommended render data returned by an operation over an iframe, for
headless testing and every-channel reach. Recorded as `OPEN` I3; this plan keeps the owner's stated direction (Effect
UI islands, same contract) as the recommendation and the render-data path as the alternative.

## 4. Data-declared pieces (phase A)

Declared in the same scripts file as hooks and operations (`ui:`), under the plugin id `scripts:<scope>/<file>`:

```ts
import { scripts, button, status, resultPanel, formPanel } from 'notrecode:scripts'

export default scripts({
  ui: [
    button({ id: 'push-main', slot: 'thread.header.actions', title: 'Push main', icon: 'upload',
             operation: 'vcs.push', input: { bookmark: 'main' } }),
    status({ id: 'open-prs', slot: 'statusbar.items', title: 'PRs',
             operation: 'my.open-prs', input: {}, field: 'count', refresh: { every: '5m' } }),
    resultPanel({ id: 'release-notes', title: 'Release notes', operation: 'my.release-notes',
                  input: {}, refresh: { on: 'vcs.ref' } }),
    formPanel({ id: 'new-task', title: 'New task', operation: 'backlog.create' }),
  ],
})
```

1. `button` expands into one `SlotItem` (`source: Command { command: 'page.scripts.<file>.<id>' }`) and one
   `PageCommand` (`run: Operation`, the fixed input, `authority` from the operation: `human` for a mutation). No new
   contract member. The palette lists it; WebMCP and the TUI run it as the same typed command.
2. `status` and `resultPanel` need a new `UiSource` member, `Query { operation, input, field?, refresh? }`, drawn by the
   shell with the generic result renderer (text for a scalar field, a key/value list for a struct, a table for an array
   of structs, from the output Schema). It is a contract any plugin may use (I2). `refresh.every` has a floor of 30 s;
   `refresh.on` names a subscription or an `events.watch` type, so nothing polls when an event exists.
3. `formPanel` needs `Form { operation, input? }`: the palette's operation form as a panel body; submit is the
   operation call; the result is drawn by the same renderer under the form.
4. Slots are validated against the registry's known slot names at load (a typo keeps the generation, hint lists the
   slots). Ids are prefixed, so a script cannot shadow a plugin's control id.
5. The TUI draws `Command` items in its command list and `Query`/`Form` sources through its generic panel (golden
   rule 3); nothing is web-only in phase A.

## 5. Scripted islands (phase B)

```ts
// <home>/scripts/pr-board.island.ts — default export follows IslandModule
import { island } from 'notrecode:scripts/ui'
export default island({ component: /* Effect UI component reading KernelClient */, events: /* Schema */ })
```

```ts
// in the scripts file
ui: [panel({ id: 'pr-board', title: 'PR board', island: './pr-board.island.ts', calls: ['my.open-prs', 'vcs.log'] })]
```

1. `DECIDED` Contract: `IslandModule` unchanged; `IslandParams`, `IslandInstance` and `IslandEvents` cross the frame
   boundary as the `Frame` source's protocol already carries calls and theme.
2. `DECIDED` Sandbox: `Frame` source, opaque origin (`sandbox="allow-scripts"`, no `allow-same-origin`), CSP
   `default-src 'none'` with only the frame runtime's own script; kernel calls through `postMessage`, checked against
   the file's `calls` by the existing `granted` check and again by the server's exposure and grant check.
3. Frame runtime: a prebuilt bundle (Effect UI + `@effect/ui-kit` + a `KernelClient` over `postMessage` + the YumCSS
   atomic sheet) served with the shell; the island module is TypeScript-stripped on the server, hash-pinned and served
   through the scripts plugin like `ui.module` serves plugin files. Its size gets a budget in
   `apps/web/src/bundle-size.ts`, loaded only when a scripted island draws.
4. Approval covers the island file's hash with its scripts file (one approval per version, plan 1 O6); a frame that
   throws reports `IslandFailed` to the host, which counts it toward the file's probation like `ScriptFailed`.
5. Phone and keyboard: the frame fills its panel; focus enters and leaves the frame with Tab; the frame runtime ships
   the same 44 px control sizes because it uses `@effect/ui-kit`.

## 6. Decisions

| # | Decision | Status | Recommendation / reason |
| - | -------- | ------ | ----------------------- |
| D1 | UI pieces live in the plan-1 scripts file and plugin (`ui:`), not a second config system | DECIDED | One loader, trust, approval and history |
| D2 | Button = existing `SlotItem` + `PageCommand`, no contract change | DECIDED | §2 |
| D3 | Scripted islands keep the `IslandModule` contract and run in a `Frame` | DECIDED (pending I3) | Owner's direction; the frame host and grants exist |
| D4 | Nothing web-only in phase A; the TUI draws every data piece | DECIDED | Golden rule 3 |
| I1 | Data-only UI without TypeScript: also accept a YAML twin of the scripts file | OPEN | Same question as plan 1 O3; recommend TS-only (the `ui:` array is data inside it) |
| I2 | `Query` and `Form` sources: open to every plugin, or scripts only | OPEN | Recommend every plugin (golden rule 16: generic rendering); several first-party panels could drop code |
| I3 | Scripted islands: Effect UI module in a `Frame` (owner's direction) or an operation returning a render tree drawn by the host with ui-kit (round-2 helper) | OPEN | Recommend the `Frame`, and add the render-tree path later only if the frame runtime's bundle cost is too high |
| I4 | A button running a mutation: run on press, or confirm the first press after each approval | OPEN | Recommend run on press (the person approved the file with its fixed input); destructive operations still need their explicit opt-in field in `input` |
| I5 | `refresh.every` floor | OPEN | Recommend 30 s, and `refresh.on` preferred whenever an event exists |
| I6 | Agent authoring preview: show the proposed UI in a draft panel before approval | OPEN | Recommend yes (U6): `page.scripts.preview` draws the proposal's items in a preview panel without registering them |

## 7. Slices (failing-first tests)

| # | Slice | Failing-first test |
| - | ----- | ------------------ |
| U1 | `button()` → `SlotItem` + `PageCommand` from a scripts file | `plugins/scripts/test/ui-button.test.ts`: `ui.contributions` lists both with prefixed ids; `page.scripts.<file>.push-main` runs `vcs.push` with the fixed input as a person; an unknown slot keeps the generation with a hint |
| U2 | `Query` source, generic result renderer, status item and result panel, refresh by interval and event | `packages/runtime-contracts/test/ui-query-source.test.ts` (decode, floor) + `apps/web/test/script-result-panel.browser.test.ts`: two instances with different input stay independent; an event refresh redraws without a poll |
| U3 | `Form` source as a panel | `apps/web/test/script-form-panel.browser.test.ts`: submit calls the operation once, a decode error shows under its field |
| U4 | Frame runtime: Effect UI + `KernelClient` over `postMessage`; fixture island in a `Frame` | `apps/web/test/frame-island.browser.test.ts`: a granted call answers, an ungranted one is refused in the frame and on the server; no network request leaves the frame; bundle budget test updated with measured numbers |
| U5 | Scripted islands from scripts files: serve stripped, hash-pinned, approval, `IslandFailed` probation | `plugins/scripts/test/island-serve.test.ts`: an edited island is pending; three frame failures revert to the previous hash |
| U6 | Preview before approval | `apps/web/test/script-preview.browser.test.ts`: a proposal's button draws in the preview panel and is absent from the real slot |
| U7 | TUI: `Command` items and `Query`/`Form` panels | `apps/tui/test/script-ui.test.ts` snapshot |

Every UI slice ships desktop (1280) and phone (390) screenshots under `apps/web/artifacts/` (golden rule 9).

## 8. Risks

1. The frame runtime duplicates Effect UI and ui-kit in a second bundle; measure it in U4 before U5 and keep it lazy.
2. A status item polling a costly query on many open pages: the 30 s floor, `refresh.on`, and the transport's shared
   subscription hubs (one run per key) bound it.
3. Prefixed control ids keep a script from shadowing a plugin's control, but a script can still crowd a slot; the slot's
   own overflow menu and compositions-style disable cover it (unverified for every slot).
