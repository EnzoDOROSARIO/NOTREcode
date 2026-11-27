> Status (2026-11-27): **Landed with scope limits**. A (single-instance), B (phone close and restore), C (zen): kqyonkrm, kznnppmm, nyxzovpv; not hardware Back.

# panel-nav: VISION §10.22 (open = focus, never crash), §10.18 (phone close + back), §10.23 (zen)

Planner: p-panel-nav, 2026-11-26. Base `main@origin` = `ea8a6ea7`. Read at `/Users/astahmer/dev/maocode-threads/agent-p-panel-nav`.
Executor: ONE Flash executor, chunks A → B → C in order, one jj revision each (they all edit `model.ts`, `update.ts`,
`view.ts`, `panels.test.ts`; parallel executors would conflict on the same hunks). Workspace:
`node tooling/agent-workspace/main.ts panel-nav` → `/Users/astahmer/dev/maocode-threads/agent-panel-nav`.

## 0. Findings (what is built, what is missing)

1. `update.ts` `open` (L197-230) already focuses an open instance (`multiple: false` or same `instanceKey`) and a unit
   test proves it (`packages/docklayout/test/panels.test.ts` "focuses the open instance…"). The gap is every OTHER
   way a layout enters the Model: `Restored` (L305), `AppliedDocument` (L431, presets, profile presets), a legacy
   `localStorage` document (`layout.ts` `withBrowserFallback`), `docklayout.save` from CLI/agent. None checks for a
   second instance. The shell draws Usage/Traces/Threads/Settings through ONE Foldkit placement each
   (`main.ts:1232` `children.usage.viewIn('usage-panel')`, `settingsSections`): two visible Usage panels draw one
   placement twice → `duplicate h.submodel slotId` (the crash be2c74ac fixed for settings sections; comment at
   `main.ts:1230`). Root cause (falsifiable): a restored layout with two `usage` panels in two groups crashes the page.
   Chunk A step A1 proves or refutes it in the browser before any fix.
2. Phone (§10.18): `apps/web/test/phone-tabs.system.test.ts` already proves close buttons + drawer lead. Missing:
   `view.ts` L1112-1114 hides the close button on the LAST panel ("The last panel stays"), and closing the shown panel
   jumps to its group neighbour (`ops.ts` `detach`), not back to what the user was looking at.
3. Zen (§10.23): nothing exists (`grep -ri zen packages/docklayout apps/web/src` → 0 hits).
4. No `main.ts`/`thread-view.ts`/`thread-panel.ts` edit is needed. One OPTIONAL hunk for the lead is in §5.

## 1. Do NOT touch

`apps/web/src/web/main.ts`, `views/thread-view.ts`, `thread-panel.ts`, `errors.ts`, `apps/web/src/dev.ts`,
`plugins/webmcp/src/driver.ts`, `plans/28-*`, `.agents/skills/real-model-ui-qa`, `VISION.md`, `plans/14-gap-audit.md`
(task vision-sync owns them; report the line changes to the lead instead), `plans/17-*`.
Allowed: `packages/docklayout/**`, `apps/web/src/web/layout.ts`, `apps/web/src/web/shell-actions.ts` (ONE action,
step C6; task shortcuts-sheet also edits this file: keep the hunk self-contained), new `apps/web/test/*.system.test.ts`,
`apps/web/test/shell-actions.test.ts` only if C6 makes it fail.

## 2. Chunk A: one instance per single-instance kind/key, on every way in (§10.22)

A1. **Reproduce first.** New `apps/web/test/panel-single.system.test.ts`, modelled on
`apps/web/test/layout-store.system.test.ts` (imports `centerGroup, openSession, platform`; seeds `maocode.layout` with
`page.evaluate(text => localStorage.setItem('maocode.layout', text), doc)` then `page.reload()`). Seed (version 2):
root `Branch row` of `g1`,`g2`,`g3` (sizes 0.4, 0.3, 0.3: fractions must sum to 1);
`g1:[p1 thread {threadId:''}]`, `g2:[p2 usage]`, `g3:[p3 usage]`, `active:'g1'`, `maximized:null`, `floating:[]`,
`seq:4`, `states:{}`. Assert: `pageErrors` is `[]`; `${centerGroup}` count is 2; `[data-wb-tab]` with text `Usage`
inside `[data-wb-center]` count is 1. Timeout 60_000 with the justification comment the other system tests use.
Shoot `panel-single/desktop-01-restored.png` with `paths.shoot`.
Run BEFORE the fix: `pnpm exec vitest run apps/web/test/panel-single.system.test.ts` → expect FAIL with a
`duplicate h.submodel slotId` page error (or a group count of 3). Paste the failure line into the revision body.
If it PASSES before the fix, stop chunk A after A2-A4 (still worth it as a guard) and tell the lead the crash did not
reproduce; do not invent another one.

A2. Unit test first, `packages/docklayout/test/panels.test.ts`, inside `describe('layout update')` (uses the file's
`setup`: kinds `notes` (multi), `counter` (`multiple:false`), `thread` (`instanceKey` = threadId)):
```ts
it('closes a second instance of a single-instance kind or key in a restored or applied document', async () => {
  const leaf = (group: string) => ({ size: 0.25, node: { _tag: 'Leaf' as const, group } })
  const layout = {
    ...emptyLayout,
    root: { _tag: 'Branch' as const, orientation: 'row' as const, children: ['g1', 'g2', 'g3', 'g4'].map(leaf) },
    groups: {
      g1: { id: 'g1', panels: ['p1'] as const, active: 'p1' }, g2: { id: 'g2', panels: ['p2', 'p5'] as const, active: 'p2' },
      g3: { id: 'g3', panels: ['p3'] as const, active: 'p3' }, g4: { id: 'g4', panels: ['p4'] as const, active: 'p4' },
    },
    panels: {
      p1: { id: 'p1', kind: 'counter', params: {} }, p2: { id: 'p2', kind: 'counter', params: {} },
      p3: { id: 'p3', kind: 'thread', params: { threadId: 't1' } }, p4: { id: 'p4', kind: 'thread', params: { threadId: 't1' } },
      p5: { id: 'p5', kind: 'notes', params: {} },
    },
    active: 'g1', seq: 6,
  }
  const document = { version: documentVersion, layout, states: {} }
  const { send, current } = await setup()
  send(Message.Restored({ document, notice: '' }))
  expect(Object.keys(current().layout.panels).sort()).toEqual(['p1', 'p3', 'p5'])
  send(Message.AppliedDocument({ document }))
  expect(Object.keys(current().layout.panels).sort()).toEqual(['p1', 'p3', 'p5'])
})
```
(Fix the `as const` / readonly typing as tsrs demands; `setup` already asserts `layoutProblem` is undefined after
every message.) Before: `node --run test:unit -- packages/docklayout/test/panels.test.ts` or
`pnpm exec vitest run packages/docklayout/test/panels.test.ts -t 'second instance'` → FAIL (5 panels).

A3. Fix in `packages/docklayout/src/update.ts`, inside `makeUpdate` after `keepStates`:
```ts
/** Which open panel this one duplicates: its kind when single-instance, else its kind and instance key. */
const identity = (panel: Panel): string | undefined => {
  const kind = registry.kind(panel.kind)
  if (kind?.multiple === false) return panel.kind
  const key = kind?.instanceKey?.(panel.params)
  return key === undefined ? undefined : `${panel.kind}/${key}`
}

/**
 * A layout from storage, a preset or an older build can hold a second instance of a single-instance kind or key; the
 * shell draws such kinds through one placement, and two draws of it crash the page. Later copies close.
 */
const singleInstances = (layout: Layout): Layout => {
  const seen = new Set<string>()
  return Layouts.panelOrder(layout).reduce((next, panel) => {
    const id = identity(panel)
    if (id === undefined) return next
    if (seen.has(id)) return Layouts.closePanel(next, { panel: panel.id })
    seen.add(id)
    return next
  }, layout)
}
```
Import `type Panel` from `./layout/schema.ts`. Then use it in two places:
`Restored`: `layout: singleInstances(upgrade(restored.layout))`; `AppliedDocument`:
`layout: singleInstances(upgrade(document.layout))`. Also `ResetLayout` is the shell's default: leave it.
Use `.reduce`/`.filter` style as written (repo style; no `let` loop needed).

A4. Checks: A2 test passes; A1 system test passes (`pageErrors` `[]`);
`pnpm exec vitest run packages/docklayout/test` green. Revision:
`fix(docklayout): close a second single-instance panel in a restored or applied layout` (body: the A1 failure line).

## 3. Chunk B: phone, every tab closes and closing goes back (§10.18)

B1. `packages/docklayout/src/model.ts` `Model`: add after `mainGroup`
```ts
/** Panels shown most recently first (not saved): on a phone, closing the shown panel goes back to the one before it. */
recent: Schema.Array(Schema.String),
```
`panels.ts` `initialModel`: `recent: []`. `pnpm run typecheck` lists any other literal Model (grep found only
`panels.ts`).

B2. `update.ts` `commit`: in the changed branch add
```ts
recent: remember(model.recent, Layouts.activePanel(model.layout)?.id, Layouts.activePanel(layout)?.id, layout),
```
with, at module level:
```ts
/** The shown panel goes first, after the one shown before it, so a first switch already has a way back; closed ones drop. */
const remember = (recent: ReadonlyArray<string>, before: string | undefined, after: string | undefined, layout: Layout) =>
  [after, before, ...recent]
    .filter((id): id is string => id !== undefined && layout.panels[id] !== undefined)
    .filter((id, index, all) => all.indexOf(id) === index)
    .slice(0, 16)
```
B3. `ClosedTab` in `update.ts` becomes:
```ts
ClosedTab: ({ panel }) => {
  const closed = Layouts.closePanel(model.layout, { panel })
  // On a phone, closing the shown panel goes back to the one shown before it, not to its group neighbour.
  const back = model.phone && Layouts.activePanel(model.layout)?.id === panel ? model.recent.find(id => id !== panel && closed.panels[id] !== undefined) : undefined
  const layout = back === undefined ? closed : Layouts.activatePanel(closed, { panel: back })
  return commit({ ...model, menu: null }, layout, focusActiveTab(layout))
},
```
Desktop keeps the group-neighbour rule on purpose (focus never jumps to another group on a desktop close).

B4. `view.ts` `phoneView` (L1112-1124): delete the `// The last panel stays…` comment and the `panels.length < 2 ? null :`
condition so every switcher item draws its close button. L1131-1132: when `current === undefined` draw
`h.div([h.Class(styles.empty), h.DataAttribute('wb-empty', '')], [inputs.emptyMain?.() ?? 'No panels open.'])` (the
shell's New thread button, same as the desktop centre at L1182). The switcher still shows with 0 panels because the
shell's `phoneLead(undefined)` returns the drawer button (`main.ts:1312`), so Threads/Settings stay reachable.

B5. Unit test in `panels.test.ts` `describe('layout update')`, a helper run twice (`phone: true` / `false`):
`setup()`; `ChangedViewport({ phone })`; open notes ×3 → tabs A, B, C in ONE group (read ids from
`Object.keys(current().layout.panels)`); `ActivatedTab` A, `ActivatedTab` C, `ClosedTab` C. Shown panel
(`Layouts.activePanel(current().layout)?.id`): phone → A (shown before C); desktop → B (`detach` picks C's
neighbour). Before B3 both give B → phone case FAILS. Also: on a phone, `ClosedTab` every panel →
`current().layout.root === null`, no defect.

B6. Browser test: extend `apps/web/test/phone-tabs.system.test.ts` with a SECOND `it.effect` (same file, its own
`openSession`): open at desktop, `setViewportSize(phone)`, wait `[data-wb-root][data-phone]`. Default layout phone
switcher lists Threads, Usage, Traces (left dock) and New thread. Steps:
1. click `[data-wb-switch]` hasText `Traces`; wait `[data-wb-switch][aria-selected="true"]` hasText `Traces`.
2. click the close in that item (`locator('xpath=..').locator('[data-wb-switch-close]')`, as the first test does).
3. assert `[data-wb-switch][aria-selected="true"]` has text `New thread` (before B3: `Usage` → FAIL).
4. click `[data-wb-switch-close]` `.first()` until `[data-wb-switch]` count is 0 (bounded loop, max 6 iterations);
   before B4 the last item has no close button and the loop leaves count 1 → FAIL.
5. `#main-new-thread` is visible, its box height ≥ 44 (it is inside `phoneTargets`? if not, assert ≥ 36 and report);
   click it; `#message-draft` appears. `pageErrors` `[]`. Shoot `phone-tabs-04-all-closed.png`.
Run: `pnpm exec vitest run apps/web/test/phone-tabs.system.test.ts`.

B7. Revision `feat(docklayout): close every phone tab and go back to the panel shown before`.

## 4. Chunk C: zen mode (§10.23)

C1. `model.ts`: `Model` add `zen: Schema.NullOr(Schema.String)` with doc `/** The panel zen mode shows alone (not
saved: the layout is untouched while it shows, so leaving restores it). */`; `KeyCommand` add `'zen'`;
`GroupAction` add `'zen'`. `panels.ts` `initialModel`: `zen: null`.

C2. `keys.ts`: `keyBindings` append `{ command: 'zen', keys: 'Ctrl+Alt+Z', title: 'Zen mode: the focused panel alone' }`;
`plain` add `KeyZ: 'zen'`. `actions.ts` needs nothing (its `commandList` reads `keyBindings`; `layout.command`
takes `zen`). `panels.ts` `keyStream`: add `zen: boolean` to `dependencies`; before the menu check:
`if (event.key === 'Escape' && dependencies.zen && !dependencies.menuOpen) { event.preventDefault(); emit(Message.Pressed({ command: 'zen' })); return }`;
`subscriptions().keys`: dependencies `{ menuOpen: Schema.Boolean, zen: Schema.Boolean }`,
`modelToDependencies: model => ({ menuOpen: model.menu !== null, zen: model.zen !== null })`.

C3. `update.ts`:
1. `keyCommand` switch: add `case 'zen': return layout` (zen is Model state, handled in `Pressed`).
2. New helper in `makeUpdate`:
```ts
/** Zen shows one panel alone: the given group's, else the main area's focused one. Leaving focuses its tab again. */
const toggleZen = (model: Model, group?: string): Return => {
  if (model.zen !== null) return { model: { ...model, zen: null }, commands: [FocusSelector({ selector: tabSelector(model.zen) })] }
  const into = group ?? openTarget(model)
  const panel = into === undefined ? undefined : model.layout.groups[into]?.active
  return panel === undefined ? { model } : { model: { ...model, zen: panel, menu: null } }
}
```
3. `Pressed`: first line `if (command === 'zen') return toggleZen({ ...model, menu: null })`; second line
`if (model.zen !== null) return { model }` (layout commands wait until zen is left, so leaving restores the same layout).
4. `ChoseGroupAction`: first line `if (action === 'zen') return toggleZen({ ...model, menu: null }, group)`.
5. `commit` changed branch: `zen: stillZen(model, layout)` with module-level
```ts
/** Zen stays while its panel is open and the shown panel is it or unchanged (a retargeted thread); opening or showing another panel leaves it. */
const stillZen = (model: Model, layout: Layout): string | null => {
  if (model.zen === null || layout.panels[model.zen] === undefined) return null
  const shown = Layouts.activePanel(layout)?.id
  return shown === model.zen || shown === Layouts.activePanel(model.layout)?.id ? model.zen : null
}
```
6. `ResetLayout`, `AppliedDocument`, `Restored`: set `zen: null`.

C4. `view.ts`:
1. `groupActions` (L388): add `{ action: 'zen', title: 'Zen mode' }` after `maximize`. Check `menuView` (around L637)
   filters by `floating`; zen has no flag so it shows for every group. `dockActions` unchanged.
2. styles: `zen: css.class({ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0, overflow: 'auto' })`,
   `zenExit: css.class({ position: 'absolute', top: 1, right: 1, zIndex: 6, minWidth: '44px', minHeight: '44px' })`
   (tokens only; `styles.root` is already `position: relative`).
3. In the returned `defineView`, after the `slot` line and BEFORE `if (model.phone)`:
```ts
const zen = model.zen === null ? undefined : model.layout.panels[model.zen]
if (zen !== undefined) return zenView(model, zen, inputs, h)
```
4. `zenView` next to `phoneView`: a `h.section` with `styles.root`, `wb-root`, `wb-zen`, `wb-saved` (as phoneView),
   `AriaLabel('Panels')`; children: `h.div([h.Class(styles.zen), h.Role('tabpanel'), h.DataAttribute('wb-body', panel.id), h.AriaLabel(titleOf(panel, inputs))], [keyedBody(model, panel, inputs, h)])`
   and `h.button([h.Type('button'), h.Class(\`${styles.iconButton} ${styles.zenExit}\`), h.DataAttribute('wb-zen-exit', ''), h.AriaLabel('Leave zen mode'), h.Title('Leave zen mode (Ctrl+Alt+Z, Escape)'), h.OnClick(Message.Pressed({ command: 'zen' }))], [glyph('close', h)])`,
   then `...notice(model, h)`. Keep `wb-body` = panel id: the shell's `inCurrent` selectors (`main.ts:405`) need it.
   Known cost: entering/leaving zen remounts the panel's DOM (scroll position resets; state is in the Model).

C5. Unit tests (`panels.test.ts`): open notes `p0`, splitRight → 2 groups; snapshot `const before = current().layout`;
`send(Message.Pressed({ command: 'zen' }))` → `current().zen` is the active panel id; `Pressed splitDown` and
`Pressed closeTab` leave `current().layout` `toBe(before)`; `Pressed zen` → `zen` null and `layout` `toBe(before)`.
Second `it`: zen on p0, `OpenedPanel notes` → `zen` null (another panel shown); zen on, `ClosedTab p0` → `zen` null;
`ChoseGroupAction { group, action: 'zen' }` sets zen to that group's active panel. Before C3 these fail on
`current().zen` undefined (type error first: write C1 before the tests).

C6. Palette row (phones have no group menu or keyboard). `apps/web/src/web/shell-actions.ts`, next to `settings.tab`:
```ts
action({
  name: 'layout.zen',
  title: 'Zen mode',
  description: 'Shows the focused thread alone, without sidebars or other panels; run it again (or Escape) to restore the layout as it was.',
  input: noInput,
  run: call => [call.m.GotPanelsMessage({ message: LayoutMessage.Pressed({ command: 'zen' }) })],
  palette: () => [{ label: 'Zen mode', keywords: 'zen focus distraction free fullscreen', input: empty, onQuery: true }],
}),
```
Check `call.m.GotPanelsMessage` exists in the `m` type (it is used at shell-actions.ts L357); if the name
`layout.zen` collides with a `layoutActions` name, use `zen.toggle`. Run `pnpm exec vitest run apps/web/test/shell-actions.test.ts`.

C7. Browser test, new `apps/web/test/zen.system.test.ts` (one `it.effect`, 60_000):
desktop: `ready`; record `const tabs = await page.locator('[data-wb-tab]').count()` and `[data-wb-dock]` count;
`pressKey(page, 'Control+Alt+z')` → `[data-wb-root][data-wb-zen]` visible, `[data-wb-dock]` count 0,
`[data-wb-tab]` count 0, `#message-draft` visible; shoot `zen/desktop-01-zen.png`. `pressKey(page, 'Escape')` with
focus on the page body (click `[data-wb-zen]` padding first? NO: Escape in the composer is ignored; use the exit
button instead): click `[data-wb-zen-exit]` → `[data-wb-zen]` detached, tab and dock counts equal the recorded ones.
Then phone: `setViewportSize({ width: 390, height: 844 })`, open the palette (`palette.open` page action is not
available without WebMCP; use `pressKey(page, 'Control+k')`, type `Zen mode`, Enter), assert `[data-wb-zen]`,
`[data-wb-switcher]` count 0, `[data-wb-zen-exit]` box ≥ 44×44, click it, `[data-wb-switcher]` back. Shoot
`zen/phone-01-zen.png`. `pageErrors` `[]`. Before C1-C4 it fails at the first `[data-wb-zen]` wait (set
`timeout: 5000` on that one wait so the failure is fast).

C8. Docs: `packages/docklayout/README.md` keys table add `| Ctrl+Alt+Z | Zen mode (Escape or the corner button leaves) |`;
one numbered item under "Rendering" for zen and one sentence on phone close/back and single instances. Revision
`feat(docklayout): zen mode shows the focused panel alone and restores the layout`.

## 5. Optional hunk for the lead (NOT for the executor): Settings dialog + Settings tab

`layout.open { kind: 'settings' }` (WebMCP/agent) while the Settings dialog is open draws `settingsSections` twice
(dialog `main.ts:1186` and panel `main.ts:1226`) → the same duplicate-slot crash. Unverified (needs a WebMCP browser).
One-line guard, `main.ts` `settingsView`: replace `settingsSections(model, h),` with
`Object.values(model.panels.layout.panels).some(panel => panel.kind === shellKinds.settings) ? null : settingsSections(model, h),`.

## 6. Traps

1. `node --run` / `pnpm exec vitest run <path>`, never bare `pnpm run` in loops. Default test timeout 2 s; system tests
   pass 60_000 with a `// Justified:` comment like their neighbours. A system test that times out under load: rerun it
   alone before debugging.
2. Bundle budgets: `packages/docklayout/test/bundle-budget.test.ts` and `apps/web/test/bundle-budget.test.ts`.
   `model.ts`/`panels.ts`/`keys.ts` are in the eager chunk; keep additions to the few lines above. If a budget trips,
   report the measured bytes, do not raise it.
3. `setup()` in `panels.test.ts` asserts `layoutProblem` after every message: a dedupe/close that breaks the tree shows
   there first.
4. Lint ratchet: `node --run lint` fails on any new warning; no `as` casts beyond `as const`, arrow functions only.
5. The shell's `phoneLead` (main.ts) returns `null` for a thread panel: with only a thread left the switcher still
   draws (one item) because `panels.length < 2 && lead === null` is false only when ≥ 2 panels. Do not change that rule.
6. Ctrl+Alt+Z on macOS: `keys.ts` reads `event.code`, so Option does not change it.

## 7. Done criteria (run once at the end, in the executor workspace)

1. `pnpm exec vitest run packages/docklayout/test` → all pass.
2. `pnpm exec vitest run apps/web/test/shell-actions.test.ts` → pass.
3. `pnpm exec vitest run apps/web/test/panel-single.system.test.ts apps/web/test/phone-tabs.system.test.ts apps/web/test/zen.system.test.ts` → 4 tests pass, screenshots written.
4. `pnpm run typecheck`, `node --run lint`, `pnpm run fmt:check` → clean.
5. Report to the lead: the A1 before-failure line, the three revision ids, and these VISION edits for vision-sync:
   §10.18 ○→✓ (phone-tabs.system.test.ts), §10.22 ○→✓ (panels.test.ts + panel-single.system.test.ts),
   §10.23 ○→✓ (zen.system.test.ts).
