> Status (2026-11-27): **Decided**. Keep the custom renderer: nwpzkuzq; conditional alternative renderer chunks not landed.

# Plan: TUI renderer — keep ours, or Effect UI over our Canvas?

Planner: p-tui-renderer (Claude Opus), 2026-11-26. Base `main@origin` (`42cfac15`). Follows `effect-ui.md` §1/§7.
Prototype (the only code written, kept): `.tmp/plans/tui-renderer-poc/` (`src/canvas-host.ts` 220 lines,
`src/tui-sidebar.ts` = the effect-ui PoC sidebar + click/wheel, `src/app.ts` parent that receives its event,
`bench/*`). Built and run in workspace `agent-p-tui-renderer` (removed). Hardware: Apple M4, **load average 25–37**
from other agents during every run: wall-clock times are noisy, instructions retired and peak footprint are not.

## 1. Answer in one table

| Axis | Ours (`apps/tui`) | Effect UI + OpenTUI | Effect UI host over our Canvas (prototype) |
| --- | --- | --- | --- |
| Mouse: click | ✓ press on any drawn row/button (`Frame.hits`, SGR 1000+1006) | ✓ per-renderable `onMouseDown/Up` | ✓ `.on('mousedown')` via host hit list (proved) |
| Mouse: wheel | ✓ timeline, lists, overlays | ✓ `mousescroll` | ✓ `.on('mousescroll')` (proved) |
| Mouse: hover/drag | ✗ (no motion mode 1003) | ✓ `enableMouseMovement` default true, drag, drop | ✗ today; host-side work (mode 1003 + `mouseover/out`) |
| Text selection | terminal-native, shift-drag (reporting on) | built-in OpenTUI selection (app owns drags) | terminal-native, like ours |
| Keyboard focus | ✓ `tab`/`shift+tab` cycle (`focusOrder` update.ts:150) | click-to-focus (`autoFocus`); **no Tab traversal** in OpenTUI (no `focusNext`; grep) — each component declares `shortcuts` | whatever components declare; Tab order = to build |
| Escape | ✓ closes the top layer, documented contract (README "Keys") | none by default; per component `{ key: 'escape' }` | same as OpenTUI |
| Screen reader / a11y tree | none (no terminal exposes one) | none (no aria/role in OpenTUI; grep) | none |
| Layout | hand rects (`layout.ts`, 49 lines), no flexbox | Yoga flexbox (padding, gap, %, grow) | tiny column/row pass; flexbox = to build |
| Wrap / unicode width | grapheme segmenter + wide-char table, `…` end-truncation | native width (`widthMethod`), wraps by default, middle `...` | ours (`Text.fit`/`wrap`) — frames identical to ours |
| Widgets | own field editor, list, markdown, code | input, textarea, select, scrollbox, markdown, code (tree-sitter) | box/text/input only |
| `@effect/ui-kit` (Dialog, Menu, Tabs…) | n/a | **not usable**: 45/47 kit modules are `Html`-only | not usable |
| Component model | one Model/update/view (797+532 lines), messages are plain unions | Schema props/model/messages/events, `shortcuts` table, child `onEmit` | same as OpenTUI (same component source) |
| Tests | plain-text screens at sizes (`test/__screens__`), flows through Update | `Story` (pure), `TestHost` (no FFI), `OpenTuiTest.captureFrame` (needs FFI) | `Story`, `TestHost` + our `Canvas.toPlainText` frames, **no FFI** |
| Runtime | Node 24 / Bun / anything | **Bun or Node ≥ 26.4 `--experimental-ffi`**, native dylib, 5 OS×arch | Node 24 / Bun / anything |
| First frame (Node 24, 7 runs) | **0.41 G instr, 14.8 MB, median 26 ms** | (Node 26 FFI, effect-ui.md) 0.96 G, 50 MB, median 199 ms | **0.48 G (+17 %), 17.9 MB, median 45 ms** |
| First frame (Bun 1.4.2) | 0.14 G, 6.5 MB, median 14 ms | (effect-ui.md) 0.75–0.84 G, 31 MB, median 265 ms | 0.21 G, 11 MB, median 35 ms |
| Bundle | 7.3 kB (3.3 kB gz) | 175 kB + 18 MB `@opentui/core` + 7 MB dylib | 177 kB / 60 kB gz; **77 kB / 28 kB gz on top of `effect`** (the real TUI already ships effect) |
| 2 000 keypresses, 200 threads, 120×40 | 34.1 G instr, 70 MB peak | n/m | 43.6–44.2 G (+28 %), 250–303 MB peak (¹) |

(¹) Not a like-for-like view: our loop draws the 37 visible rows, the PoC component builds 200 keyed vnodes per update
(no windowing). Peak grows sub-linearly (500 presses 141 MB, 6 000 presses 233 MB): GC heap, not a leak.
`--conditions=production` (Effect UI's `#dev` → `devOff`) changed nothing (44.06 G / 300 MB).

TL;DR: **their DX is better** (typed messages, declarative shortcuts, `Story` tests, child composition), **their UX is
not clearly better**: OpenTUI adds hover/drag/built-in selection and real widgets, but has no Tab order and no escape
contract by default and no a11y; ours has the explicit focus cycle and escape rule. **Perf: ours wins** at every layer;
OpenTUI loses by 2–6×. **A custom host is cheap and works** — the same component source renders through our
`Canvas`/`Paint` on Node 24 with no OpenTUI at +17 % first-frame instructions, +28 % per update.

## 2. Is there a pluggable renderer interface? Yes

`@effect/ui/Renderer` `Host<Node>` (Renderer.ts:178–231) is a react-reconciler-like DOM-ish contract: `createElement`,
`createText`, `setText`, `setAttr`, `setProp`, `insertBefore`, `remove`, `parentOf`, `nextOf`, `setEvents`, `elements`,
`controlled`, `runsMounts`, optional `commit`, `createContainer`, `events`, `removeChildren`, `head`, `hydration`.
Mount: `Renderer.mount(component, props, root)` with `Renderer.Renderer { host }`, the vocabulary's host marker
(`OpenTui.Host`: focus/blur/scrollTo/scrollBy/measure/quit) and `OpenTuiSubscription.GlobalEvents` (a
`Context.Reference`, `listen(event, listener)`), all in context. Key fact: `OpenTui.ts`, `OpenTuiSubscription.ts`,
`OpenTuiKeyboard.ts` import `@opentui/core` **as types only**; only `OpenTuiHost.ts` (and the barrel `index.ts`) load it.
Importing `@effect/ui-opentui/OpenTui` + `/OpenTuiSubscription` deep keeps OpenTUI out (bundle grep: 0 hits).

The prototype host (`canvas-host.ts`): a node is `{ tag, props: Map, children, parent, text, events }`; `setProp`
flattens style props (`border`, `borderColor`, `fg`, `bg`, `width`, `wrapMode`…); `commit` schedules one microtask
paint = `Canvas.create` → `draw` (box border/title, column/row stacking, text fit/wrap, input with caret) →
`Paint.frame` diff against the previous screen. Keys: `GlobalEvents.listen('keypress')` gets each key first (shortcut
tables, `preventDefault`), then the focused `input` edits its own buffer and fires `input` (controlled `value`, as
OpenTUI's InputRenderable does — without a host buffer, typing between flushes drops keys: hit during the spike).
Mouse: the paint records `{ rect, node }`; a press/wheel resolves the innermost hit and walks up to a handler.

## 3. Syntax, same screen

Ours (view.ts:251–273, update.ts:427–448 — 45 lines, plus model fields and the key router):
```ts
Canvas.box(screen, rect, focused ? theme.focusBorder : theme.border, `threads ${model.threads.length}`)
Canvas.put(screen, x, rect.y + 1, Text.fit(searching ? `/ ${query}` : '/ search', width), searching ? theme.text : theme.faint)
threads.slice(start, start + rows).forEach((thread, offset) => {
  Canvas.put(screen, x, rect.y + 2 + offset, Text.fit(`${marker} ${thread.title}`, width), style)
  hits.push({ rect: { x, y: rect.y + 2 + offset, width, height: 1 }, target: { _tag: 'Thread', id: thread.id } })
})
// update: if (key.id === 'up' || key.id === 'down' || (!sidebar.searching && key.text === 'k' …)) …
```
Theirs (tui-sidebar.ts, 86 lines self-contained incl. Schemas, messages, update, shortcuts):
```ts
subscriptions: ({ props }) => [props.focused && OpenTuiSubscription.shortcuts([
  { key: 'down', message: SidebarMessage.PressedDown(), whileTyping: true }, { key: 'j', message: SidebarMessage.PressedDown() }, …])],
view: (h, model) => h.box.style({ border: true, borderColor: …, flexDirection: 'column', width: 24, height: '100%' })
  .title(`threads ${h.props.threads.length}`)
  .on('mousescroll', ({ scroll }) => SidebarMessage.ScrolledList({ delta: scroll?.direction === 'up' ? -1 : 1 }))
  .children(model.searching ? h.input.value(model.query).focused(true).on('input', ({ value }) => SidebarMessage.UpdatedQuery({ value })) : h.text.children('/ search'),
    ...threads.map(thread => h.text.key(thread.id).on('mousedown', () => SidebarMessage.ClickedThread({ id: thread.id })).children(…)))
```
Theirs is local (hit targets, keys and state live with the element); ours spreads one feature over view, update,
model, `Hit` targets and `loop.ts`. Theirs is more verbose per element and needs Schemas for every message.

## 4. YumCSS in the terminal: yes, but only as a style-object compiler

`yumcss/opentui` (installed 0.0.0, `dist/backends/opentui.js`, 215 lines) turns design-token `css({...})` into a plain
OpenTUI style object, no `@opentui/core` import: `{ padding:'4px', width:'96px', border:'1px solid #3f3f46', gap:'4px' }`
→ `{ padding:1, width:24, border:true, borderColor:'#3f3f46', gap:1 }` (4 px = 1 cell). It **throws** on
`borderRadius`, `boxShadow`, `fontSize`, grid, transitions, and passes `color`/`backgroundColor` through unchanged
(OpenTUI text wants `fg`/`bg`: a mapping gap). Fit: it would feed `.style()` in either host and share tokens with the
web preset; it gives no layout or rendering, so it does not change the decision. Only worth wiring once a TUI host
understands `padding`/`gap` (§6 chunk T2).

## 5. Verdict

1. **Adopt OpenTUI for the TUI: REJECTED** (unchanged; numbers above and effect-ui.md §1: FFI runtime, 2–6× cost).
2. **Keep ours: DECIDED for now.**
3. **Effect UI `Host` over our `Canvas`: stays CANDIDATE, upgraded to "proven feasible".** Not recommended to start
   yet. Gate — start only when all hold: (a) the web strangler (effect-ui.md) reaches phase 3, so one component model
   across web and TUI pays off; (b) Effect UI is on npm or its API held for 4 weeks (273 commits in 11 days today);
   (c) a windowed sidebar measures ≤ +15 % instructions per update vs ours and ≤ 2× our peak memory (today +28 %, 3.6×,
   with the unwindowed caveat). Expected cost when the gate opens: host to parity ~1.2–1.8 k lines (flex subset with
   padding/gap/grow/% and absolute overlays ~400, scrollbox ~150, textarea with bracketed paste ~250, select/list ~100,
   focus traversal + escape stack ~150, hover/drag mode 1003 ~80, tests), then porting `apps/tui` (3.5 k lines)
   screen by screen behind a flag. Benefit: `Story` tests, local mouse/keys per element, shared mental model with the
   web; loss: +17–28 % CPU, +3 MB first frame, +28 kB gz, a pre-1.0 dependency in the CLI path (golden rule 10 budget
   must be re-measured with the real `mao tui` bundle).
4. Cheap wins for ours, independent of the decision (not chunked here; propose separately): hover via mode 1003 in
   `Paint.enter` + `keys.ts`; a declared escape/focus stack test per overlay.

## 6. Chunks (only when §5.3's gate opens; DeepSeek Flash executors)

Rules: own workspace (`node tooling/agent-workspace/main.ts <name>`, then `pnpm install --offline --frozen-lockfile`
except T0), `node --run`, 2 s test timeout, no `node:*` imports, never touch `apps/tui/src/app/*` (the live TUI) or
`apps/web`. Order: T0 → T1 → (T2 ∥ T3) → T4.

### T0 — dependency (executor 1)
Files: `pnpm-workspace.yaml` (catalog `@effect/ui-opentui` at the same sha as `@effect/ui`), `packages/tui-host/package.json`
(new: deps `@effect/ui`, `@effect/ui-opentui`, `effect`; **no** `@opentui/core`). Done: `pnpm install`; a test that
bundles `packages/tui-host/src/index.ts` with rolldown and asserts no module path matches `/@opentui\/core/` (fail
first by importing `@effect/ui-opentui` from the barrel).

### T1 — port the prototype host (executor 1)
Files: `packages/tui-host/src/canvas-host.ts` (from `.tmp/plans/tui-renderer-poc/src/canvas-host.ts`; move
`Canvas`/`Paint`/`Text`/`Colors` imports to `@maocode/tui/render/*` exports — add those exports to
`apps/tui/package.json` only), `packages/tui-host/test/sidebar.test.ts` (the six checks of `bench/check.ts` as
`it.effect` cases with a `settle` on `Effect.yieldNow`/`setImmediate`, the PoC sidebar as fixture). Red first: drop the
`mousedown` dispatch in `mouse` → "a click on row 2 opens t2" fails (shown in the spike). Done:
`pnpm exec vitest run packages/tui-host/test/sidebar.test.ts` 6/6.

### T2 — layout subset (executor 2)
Files: `packages/tui-host/src/layout.ts` (new), `test/layout.test.ts`. `padding`, `gap`, `flexGrow`, `%`/number
`width`/`height`, `position:'absolute'` + `top/left` for overlays, `border`. One test per property comparing
`Canvas.toPlainText` with an inline expected frame. Then accept `yumcss/opentui` output: map `color`→`fg`,
`backgroundColor`→`bg` in the host (test with a `css({ padding: '4px', color: … })` input).

### T3 — focus, escape, hover (executor 3)
Files: `packages/tui-host/src/focus.ts` (new), test. `tab`/`shift+tab` over elements with `focused` capability in
tree order, an escape stack (innermost overlay first, mirrors apps/tui README "esc" row), `mouseover/mouseout` from
SGR motion (mode 1003) — red first: a test that hovers row 2 and expects the `mouseover` message.

### T4 — measure gate (c) (executor 1)
Files: `packages/tui-host/bench/{first-frame,steady}.ts` from the PoC, with a **windowed** sidebar (render only
visible rows). Record instructions and peak (`/usr/bin/time -l` ×7, report load average) next to ours. If over
budget, stop and hand back numbers — do not port screens.

## 7. Traps found
1. `import { OpenTui } from '@effect/ui-opentui'` loads `OpenTuiHost` → `@opentui/core` (native). Deep-import
   `@effect/ui-opentui/OpenTui` and `/OpenTuiSubscription`.
2. A root's events go nowhere: wrap in a parent with `Child(h, { props, onEmit })` (prototype `app.ts`).
3. Inputs must hold their own buffer between flushes (controlled `value` arrives a flush later).
4. Unmount on scope close paints an empty frame: capture frames inside the scope.
5. `npm` warns `EBADENGINE` (`@opentui/core` wants Node ≥ 26.4) even when only types are used.
6. Effect UI's `#dev` condition defaults to dev; `--conditions=production` for any benchmark.

## 8. Reproduce
Copy `.tmp/plans/tui-renderer-poc/` to `<fresh workspace>/.tmp/tui-host/` (sources import
`../../../apps/tui/src/render/*`), then `npm install` there (pkg.pr.new snapshot 4d6d7ec, `@opentui/core` 0.9.9 for
types only, effect 4.1.5, rolldown).
`node bench/check.ts` → 6 `ok`; `node bench/bundle.ts && SHOW=1 node .out/first-frame.mjs` → the frame above;
`/usr/bin/time -l node .out/{tui-ours,first-frame}.mjs`; `node bench/steady{,-ours}.ts`.
