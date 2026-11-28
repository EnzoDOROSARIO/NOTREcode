> Status (2026-11-28): **In progress**. A (dependency), C (bridge), first Settings islands and versioned migration: lxlouoym, suloryxm, umtnvymw, psrqvnnz, uwxlklup. Phase 3 opened with the sidebar's thread list on an island (r-eui-shell patches: `shell-channel`, `thread-list-component`); the thread panel, timeline, composer and palette remain, and so does the Foldkit shell.

# Plan: migrate the web UI from Foldkit to Effect UI (strangler); keep the custom TUI

Planner: p-effect-ui (Claude Opus), 2026-11-26. Base: `main@origin` (`db6bbc0f`). PoC sources (the only code written):
`/Users/astahmer/dev/maocode-threads/thread-410c9f/.tmp/plans/effect-ui-poc/` (`src/usage.ts`, `src/tui-sidebar.ts`,
two tests, `bench/*`). The PoC workspace `agent-p-effect-ui` has been removed.

## 1. Decision and evidence

**Web: migrate to Effect UI, strangler-style, Effect UI loaded only in lazy chunks until the shell moves.**
**TUI: keep our renderer** (`apps/tui`). Effect UI's terminal target (OpenTUI) loses on startup, memory, runtime
requirements and portability; revisit only as an Effect UI `Host` over our own `Canvas` (CANDIDATE, §7).

What Effect UI is (read in `~/.references/effect-ui`, commit `4d6d7ec`, cloned with `--depth 1`):

1. `@effect/ui` (core, host-agnostic: `Component`, `Command.Service`, `Subscription`, `Query`, `Router`, `Feature`,
   `Mount`, `Component.lazy`, `h.keepAlive`), `@effect/ui/html` (DOM host, SSR, hydration, Markdown), `@effect/ui-kit`
   (≈50 unstyled headless components: Dialog, Tabs, Menu, Select, Combobox, Toast, VirtualList…), `@effect/ui-devtools`
   (message log overlay, time travel, Node MCP server, WebMCP, Vite plugin that keeps component state across reloads),
   `@effect/ui-opentui` (terminal). MIT. Elm architecture with Schemas for props/Model/messages/events; it names itself a
   Foldkit successor (ports Foldkit's examples, keeps Foldkit's naming rules, LLMS.md "differs from Foldkit in five
   places"). Authors: tim-smart (Effect core) and devinjameson (Foldkit's author).
2. Maturity: repo created 2026-11-15 (11 days), 273 commits, 114 stars, version `0.0.0`, **not on npm**; snapshots
   only from `https://pkg.pr.new/Effect-TS/ui/@effect/<pkg>@<sha>`. Peer `effect ^4.1.4`: our pinned 4.1.5 works
   (typecheck and tests below).
3. Testing: `Story` (update only, Commands as data, end check fails on unacknowledged effects — stricter than Foldkit's),
   `Scene`/`HtmlScene` (happy-dom, roles, clicks, `resolve`, `emitted`), `Play` (whole app), `TestHost`.

Measured (Apple M-series, machine under load from other agents; commands run in `agent-p-effect-ui`):

| Check                                                   | Command                                                       | Result                                                                                                                 |
| ------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Usage port typechecks on effect 4.1.5                   | `npx tsrs --noEmit -p poc/effect-ui/tsconfig.json`            | 0 errors                                                                                                               |
| Usage Scene/Story tests                                 | `pnpm exec vitest run poc/effect-ui/test/usage.scene.test.ts` | 4/4 pass, 23 ms                                                                                                        |
| …can fail                                               | same, after `ClickedStartThread: $ => $.model`                | 1 failed / 3 passed                                                                                                    |
| TUI sidebar FFI-free tests (Node 24)                    | `pnpm exec vitest run poc/effect-ui/test/tui-sidebar.test.ts` | 2/2 pass                                                                                                               |
| Bundle: transport + one `usage.report` call, no UI      | `node poc/effect-ui/bench/bundle-size.ts`                     | 172 581 B / **56 772 B gz**                                                                                            |
| Bundle: Usage on Foldkit + Foldkit Plus                 | same                                                          | 518 010 B / **174 332 B gz** (foldkit 355 k, foldkit-mixins 145 k, bundle 18 k, mixins-ui 16 k rendered; effect 508 k) |
| Bundle: Usage on Effect UI                              | same                                                          | 302 098 B / **102 248 B gz** (@effect/ui 209 k rendered; effect 413 k)                                                 |
| ⇒ framework cost over baseline                          |                                                               | Foldkit+Plus **+117.6 kB gz**, Effect UI **+45.5 kB gz** (−72 kB gz, −61 %)                                            |
| TUI sidebar first frame, our renderer, Node 24 bundle   | `node .out/tui-ours.mjs` ×5                                   | 40–65 ms (median 51); 7.3 kB JS                                                                                        |
| TUI sidebar first frame, Effect UI + OpenTUI, Bun 1.4.2 | `bun .out/tui-effect-ui.mjs` ×5                               | 104–311 ms (median 265); 175 kB JS + 18 MB `@opentui/core` + 7 MB native dylib                                         |
| same, Node 26.5.1 `--experimental-ffi`                  | ×5                                                            | 152–634 ms (median 199)                                                                                                |
| Peak memory footprint / instructions                    | `/usr/bin/time -l` ×3                                         | ours Node 15 MB / 0.40–0.53 G; ours Bun 6 MB / 0.14 G; OpenTUI Bun 31 MB / 0.75–0.84 G; OpenTUI Node 26 50 MB / 0.96 G |
| Full custom TUI today (context)                         | `node apps/tui/bench/startup.ts 5`                            | firstFrame 372 ms, connected 1 664 ms (source mode, loaded machine)                                                    |

Rendering correctness (frames in the PoC run): OpenTUI drew the sidebar right after `wrapMode: 'none'` (default wraps
titles onto two rows); it truncates in the middle with ASCII `...` (`Fix the...tcher test`) where ours ends with `…`;
the search field replaced the `/ ` prefix. All fixable, none better than ours. OpenTUI needs **Node ≥ 26.4 with
`--experimental-ffi` or Bun**: our pin is Node 24.11.1 (`.node-version`), `mao` ships a Node bundle, and prebuilt
native libs exist only for darwin/linux(glibc, musl)/win32 × x64/arm64 (no Android/Termux, no FreeBSD) — against golden
rule 6 (runs anywhere) and rule 10 (CLI budget: warm start < 50 ms). Code size: the Effect UI sidebar is 79 lines
self-contained; ours is 52 sidebar lines (`drawSidebar` view.ts:251–273, `updateSidebar` update.ts:427–448,
`sidebarThreads` lists.ts:110–116) on a 700-line in-repo renderer we already own and test (`test/__screens__`).

Inventory of what moves (main@origin):

1. `apps/web/src/web`: 81 `.ts` files, 16 450 lines; 52 import Foldkit. `packages/docklayout`: 12 files import Foldkit
   (3 783 lines total). No plugin package imports Foldkit; plugins reach the page through `ui.contributions`
   (`Builtin` / `Module` / `Frame`, packages/docklayout/src/sources.ts).
2. Foldkit Plus actually used: `foldkit-mixins-ui` `Button.view` (96 calls) and `Button.style`/`Recipes` (15, all in
   `ui/button.ts`), `Dialog` (2), `Tabs` (1); `foldkit-bundle` `Bundle` (22 files: composition, `Bundle.lazy`,
   `withChild`); `foldkit-surface` `Module`/`Surface` (3 files: UI-module validation); `foldkit-mixins` Theme/AppStyle
   (`entry.ts`). `@foldkit/ui` dialog (1).
3. Public surface that a migration changes: the `Module` plugin UI API (`pluginUiApi`, sources.ts:50–60 — hands plugins
   Foldkit's `defineView`, `defineMessageUnion`, `Command`, `Mount`, `hosted`); docs/guide/plugin-author.md §4. `Frame`
   (iframe + postMessage) is framework-free and does not change.

## 2. Migration order (strangler)

Phase 0 — groundwork (this plan, chunks A–C). Effect UI enters as a dependency pinned to one snapshot sha, never in the
`vendor` chunk (LLMS.md "Code splitting": a vendor group pulls lazy-only framework modules back into the initial load),
and only through lazy chunks, so the page's initial budget does not grow during coexistence.
Phase 1 — leaf panels, one per chunk (D first, then the same recipe): Usage, Plugins, Budgets, Traces, Config,
Plugin manager, Backlog body, Onboarding body. Each keeps its Foldkit `Bundle.lazy` declaration in `views/<name>.ts`
(so `main.ts` is untouched) and its `-body.ts` view becomes one **island** (a Foldkit Mount that mounts the Effect UI
component). The island reads what it needs through kernel operations itself; props stay small and stable.
Phase 2 — plugin UI API v2: `Module` bodies may export an Effect UI component (`api.version === 2`), v1 Foldkit
`hosted` stays until every first-party module moved; docklayout hosts both. Needs plans/09 "Plugin UI delivery" update.
Phase 3 — thread panel, timeline, composer, palette, thread list (owns `main.ts`, `views/thread-view.ts`,
`thread-panel.ts`: blocked while another session edits them).
Phase 4 — shell root: `entry.ts` mounts an Effect UI root, docklayout's view moves, `foldkit`, `foldkit-bundle`,
`foldkit-surface`, `foldkit-mixins(-ui)`, `@foldkit/*` are removed; initial budget lowered by the measured cut
(expected order −70 kB gz from the table above; measure, do not assume).

What of Foldkit Plus stays: everything during coexistence (the islands live inside a Foldkit page). After phase 4,
nothing is required: `Bundle`/`Bundle.lazy`/`withChild` → components, `Component.lazy`, `h.keepAlive`; `Surface`/`Module`
validation → Effect UI's Schema-typed props/messages/events; `Button`/`Dialog`/`Tabs` → `@effect/ui-kit` headless
components styled with YumCSS; the Button recipe styles → YumCSS classes in `apps/web/src/web/ui/` (chunk B). Keep a
Foldkit Plus piece only if a phase finds no ui-kit equivalent; record it in the new plan with the reason.

Risks: (1) API churn — 273 commits in 11 days; pin one sha, upgrade deliberately in its own commit with the PoC tests
as canary. (2) Not on npm — pkg.pr.new URLs in the lockfile; integrity is pinned by pnpm, but offline installs need the
store warmed; if pkg.pr.new disappears, vendor the tarballs (MIT). (3) Two runtimes in one page during coexistence —
islands are separate Effect UI roots: no shared Model, events cross by callback; keep islands leaf-level.
(4) HMR: Foldkit's Vite plugin preserves Model; Effect UI's equivalent is in `@effect/ui-devtools` `DevToolsVite`
(unproven here; plans/03 HMR budget is about server plugins, unaffected). (5) `Story` end checks are stricter: every
Command/event must be acknowledged, so tests are longer but catch more.

## 3. Chunks for executors (DeepSeek Flash)

Rules for every chunk: work in your own workspace (`node tooling/agent-workspace/main.ts <name>`, then
`pnpm install --offline --frozen-lockfile`, except chunk A which changes the lockfile); `node --run`, not `pnpm run`;
2 s default test timeout (a load-induced timeout: rerun the file alone before investigating); no `node:*` imports;
phone 390 px / 44 px targets for anything drawn. **Never touch** `apps/web/src/web/main.ts`,
`apps/web/src/web/views/thread-view.ts`, `apps/web/src/web/{errors,thread-panel}.ts`, `apps/web/src/dev.ts`,
`plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`, `AGENTS.md`,
`plans/09-decisions.md` (lead-owned until the user approves §5).

Order: A first (dependency + lockfile). Then B and C in parallel. D after B and C land. E is independent of all.

### Chunk A — dependency, pin, vendor exclusion (executor 1)

Files: `pnpm-workspace.yaml`, `apps/web/package.json`, `apps/web/src/vite-config.ts`, `apps/web/test/bundle-budget.test.ts`, `pnpm-lock.yaml`.

1. `pnpm-workspace.yaml` catalog (after `'@foldkit/ui': 0.171.0`, line ~21): add
   `'@effect/ui': https://pkg.pr.new/Effect-TS/ui/@effect/ui@4d6d7ec` and the same for `@effect/ui-kit`. Comment above:
   `# Effect UI is not on npm: one snapshot sha for all its packages, upgraded in its own commit (plans/<n>-effect-ui.md).`
2. `apps/web/package.json` dependencies: `"@effect/ui": "catalog:"`, `"@effect/ui-kit": "catalog:"`; devDependencies:
   `"happy-dom": "21.0.4"` (and add `happy-dom: 21.0.4` to the catalog if a second manifest needs it). `pnpm install`.
   Check: `ls apps/web/node_modules/@effect/ui/dist/html/BrowserHost.js` exists.
3. Failing-first test in `bundle-budget.test.ts`, after the WB7 block (line ~45): assert no initial module matches
   `/\/node_modules\/@effect\/ui(-kit)?\//u`, message `'Effect UI loads only with a lazy island until the shell moves (plans/<n>)'`.
   It passes now (nothing imports it). Make it fail on purpose: temporarily add `import '@effect/ui/html'` to
   `apps/web/src/web/entry.ts`, run `pnpm exec vitest run apps/web/test/bundle-budget.test.ts` → FAIL; remove it.
4. `vite-config.ts` `lazyOnly` (line 58): add `'/@effect/ui/'`, `'/@effect/ui-kit/'` with the comment line
   `// Effect UI: never in vendor (its docs: a vendor group pulls lazy-only framework modules into the initial load).`
5. Done: `pnpm exec vitest run apps/web/test/bundle-budget.test.ts` passes; `node apps/web/src/bundle-size.ts` entry and
   initial numbers unchanged within ±200 B gz (record both in the commit body). Commit:
   `build(web): add Effect UI (snapshot 4d6d7ec) outside the vendor chunk`.

### Chunk B — YumCSS button classes (executor 2)

Files: new `apps/web/src/web/ui/button-classes.ts`, `apps/web/test/styles.test.ts` (one case).

1. Read `ui/button.ts` (`ButtonStyles` from `Recipes.Button.style`) and `foldkit-mixins-ui/dist/recipes/button.js` for
   the recipe's values (`primary`, `solid`, `outline`, `ghost` × `sm`/`md`). Write `buttonClasses` as `css.class({...})`
   per variant with the same tokens, 44 px min height on `sm` and `md` (DESIGN.md phone rule), `pressable` composed in.
2. Failing-first: a `styles.test.ts` case that builds the app and asserts the stylesheet has a rule from
   `button-classes.ts` (import one class, check the sheet contains it). Fails before step 1's file exists.
3. Do not replace any existing `Button.view` call (that is each view's own chunk). Done: `pnpm exec vitest run apps/web/test/styles.test.ts`.

### Chunk C — the island bridge (executor 3)

Files: new `apps/web/src/web/effect-ui/island.ts`, new `apps/web/test/island.test.ts`.

1. `mountIsland({ component, events, props, element, layer, onEvent })` (`events` = the component's own events Schema,
   so the payload stays typed — no `Schema.Unknown`): a scoped Effect that defines a host component `Island`
   (`Html.component({ name: 'Island', model: Schema.Struct({}), message: UiSchema.TaggedEnum({ Emitted: { event: events } }) })`)
   whose view renders the child `component(h, { props, onEmit: event => IslandMessage.Emitted({ event }) })` and whose
   update runs a `Command.make('ForwardIslandEvent', …)` calling `onEvent` (ends in `Command.asNoop`); mounts it with
   `BrowserHost.mountEffect(Island, {}, element, { head: false })` provided with `layer`.
2. `islandMount(name, load)`: a Foldkit `Mount.defineStream` (pattern: `views/draft-body.ts` `DraftEditor`, lines 86–105)
   whose `execute` awaits `pageClient` (kernel-client.ts), lazy-imports the component module, provides
   `Layer.succeed(KernelClient, client)`, runs `mountIsland` and offers each event to the Mount's queue.
   `island.ts` itself must only be reached by `import()` from a `-body.ts` file.
3. Failing-first `island.test.ts` (`// @vitest-environment happy-dom`): define a tiny Effect UI component with one button
   emitting `Pressed`; `mountIsland` into a `document.createElement('div')`, click the button, assert `onEvent` got
   `{ _tag: 'Pressed' }`; close the scope and assert the div is empty. Show red first by writing the test before
   `island.ts` (import error) and once with `onEmit` not wired.
4. Done: `pnpm exec vitest run apps/web/test/island.test.ts`; `npx tsrs --noEmit -p tsconfig.json` clean for the file.

### Chunk D — first view: Settings › Usage on Effect UI (executor 1, after A–C)

Files: new `apps/web/src/web/views/usage-component.ts`, `apps/web/src/web/views/usage-body.ts`,
`apps/web/src/web/views/usage.ts`, new `apps/web/test/usage.effect.test.ts`, `apps/web/test/empty-states.scene.test.ts`
(usage case only).

1. Copy `effect-ui-poc/src/usage.ts` to `views/usage-component.ts`; fix imports to `../design/…`, `../errors.ts`,
   `../kernel-client.ts`; replace `primarySm` with chunk B's class. Replace the `titles` prop by a `threads.list` read in
   a `Query` or a second Command, so the island has no props (decision §2 phase 1).
2. Copy `effect-ui-poc/test/usage.scene.test.ts` to `test/usage.effect.test.ts` (import path → `../src/web/views/usage-component.ts`).
   Red first: run it before step 1 (module missing), then with the emit removed (see §1 table).
3. `usage-body.ts` view → `h.div([h.Id('usage-island'), h.OnMount(UsageIsland({}))], [])` where
   `UsageIsland = islandMount('UsageIsland', () => import('./usage-component.ts'))` (same `h.OnMount(Mount(args))` form as
   `draft-body.ts:289`); the component keeps `id="usage"` on its own section; `update` maps the island's `RequestedNewThread` to
   the existing `StartedThread` OutMessage. `usage.ts` keeps `Bundle.lazy` with an empty Model; drop `LoadUsage`
   and the `turns` subscription (they moved into the component). Keep every DOM id (`usage-by-thread`,
   `usage-by-model`, `usage-start-thread`, `usage-error`) so `test/usage-settings.system.test.ts` and
   `redesign.system.test.ts` keep working.
4. `empty-states.scene.test.ts`: the usage case can no longer see inside the island; move its assertions to
   `usage.effect.test.ts` (already there) and keep a Foldkit Scene asserting the `#usage-island` host renders.
5. Done: `pnpm exec vitest run apps/web/test/usage.effect.test.ts apps/web/test/empty-states.scene.test.ts apps/web/test/bundle-budget.test.ts`;
   `pnpm exec vitest run apps/web/test/usage-settings.system.test.ts` (Playwright, desktop + 390×844);
   `node apps/web/src/bundle-size.ts`: initial unchanged (±1 %), `usage-body` lazy chunk grows by Effect UI (record
   the number); `MAOCODE_SCREENSHOTS=1` phone + desktop shots of Settings › Usage, empty and with rows.

### Chunk E — record the TUI decision (executor 2, any time)

Files: `apps/tui/README.md` (new section "Framework", 6 lines), new `apps/tui/bench/README.md` row if a bench README
exists. Content: the §1 TUI rows (first frame, footprint, runtime requirement), "keep our renderer; an Effect UI `Host`
over `Canvas` is CANDIDATE". No code. Done: `node --run fmt:check`.

## 4. Done criteria for the batch (lead)

1. `pnpm exec vitest run apps/web/test/{bundle-budget,styles,island,usage.effect,empty-states.scene}.test.ts` → all pass.
2. `pnpm exec vitest run apps/web/test/usage-settings.system.test.ts apps/web/test/redesign.system.test.ts` → pass at
   1280×800 and 390×844 (no control < 44 px, no sideways pan).
3. `node apps/web/src/bundle-size.ts` → entry ≤ 65 000, initial ≤ 320 000 B gz; no `@effect/ui` module in initial chunks.
4. `pnpm run typecheck`, `pnpm run lint` (ratchet, knip caps: `apps/web` gains files, not unused exports), `node --run fmt:check`.

## 5. Changes that need the user's OK (lead applies after approval)

1. AGENTS.md architecture rule 9, replace with:
   > 9. **The web UI is Effect UI** (`@effect/ui`, `@effect/ui-kit`), as a plugin. New and rewritten views are Effect UI
   >    components; Foldkit views remain until their migration step in [plans/<n>-effect-ui.md](plans/<n>-effect-ui.md)
   >    lands, and an Effect UI view inside a Foldkit page is an island (`apps/web/src/web/effect-ui/island.ts`). Reuse
   >    `@effect/ui-kit` components before writing framework code. Web styling uses YumCSS with the maocode preset (typed
   >    `css()` next to each view, tokens only, one atomic stylesheet; see apps/web/README.md#styling-a-view).
2. plans/09-decisions.md rows "Frontend" and "Frontend packages": `DECIDED` Foldkit → `DECIDED` Effect UI (strangler,
   2026-11-26, this evidence); "Plugin UI delivery" and "First-party plugin UI": add the v2 Module API (phase 2) as
   `PREFERRED` until built. plans/16-stack-review.md Foldkit rows: "Keep" → "Replace by Effect UI (phase 4)"; add an
   Effect UI row "Adopt, pinned snapshot; watch churn". plans/02-kernel-plugins.md item 1 likewise.
3. New `plans/<next free number>-effect-ui.md` from this file's §1–§3 with a progress table and "Resume here".
4. TUI: plans entry "Effect UI OpenTUI for the TUI: `REJECTED` 2026-11-26 (numbers §1); Effect UI Host over our Canvas:
   `CANDIDATE`".

## 6. Traps found while planning

1. `node apps/tui/bench/startup.ts N --bundle` fails on main: rolldown cannot load `@number0/iroh-darwin-arm64`'s
   `.node` (UNLOADABLE_DEPENDENCY). Pre-existing, not this plan's; source mode works.
2. Effect UI root components have no outward event channel: events reach a parent only through `onEmit`, hence the
   `Island` host component and a Command service in chunk C.
3. `HtmlLocator` has `role`, not `text`: text queries are `Locator.text` from `@effect/ui/testing`.
4. Foldkit Plus Button recipes are `NamedStyle` objects whose CSS the Foldkit theme injects at runtime; inside an island
   `ButtonStyles.x.pieces.button?.classes` works only while that stylesheet is in the page — use chunk B's classes.
5. Component props are fixed at mount for a root (`BrowserHost.mount(component, props, el)`); changing props means a
   remount, so islands read their data through operations instead of shell props.
6. OpenTUI text wraps by default (`wrapMode: 'none'` + `truncate: true` for one-line rows).
7. `sed -i` on this machine is GNU sed (no `''` argument).

## 7. Open, for later

1. Effect UI `Host` for our terminal renderer (`Renderer.Host` is a DOM-like interface: `createElement`, `setAttr`,
   `insertBefore`, `setEvents`, ~700 lines in `Renderer.ts`): would give the TUI the same component model and Story
   tests without FFI; needs a layout pass we do not have. Size it before proposing.
2. Phase 2's v2 plugin Module API shape (what `pluginUiApi` hands an Effect UI module) needs its own short plan.
