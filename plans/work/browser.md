> Status (2026-11-27): **Partly landed**. Settings slots and mobile header menus (xlonqslx); full system-suite repair not established by those changes.

# Plan: `node --run test:system` green (plans/17 BS1, BS3)

Planner: p-browser, 2026-11-25. Base: `main@origin` = `9c355ba3`. Every change below was applied and run in a
scratch workspace on that base. The result is in **`.tmp/plans/browser.patch`** (24 files, `git apply`-able from a
workspace root). Executors may apply only their chunk's files with
`git apply --include='<path>' /Users/astahmer/dev/maocode-threads/thread-410c9f/.tmp/plans/browser.patch`, then
read each diff. The steps below say what each hunk does and why.

## 1. Root causes (measured)

Full run on main@origin: 30 failed / 257 passed (`vitest run --project system --reporter=json`). Each file was then
rerun alone with `node_modules/.bin/vitest run --project system <file>`:

1. **Phone navigation (BS1).** The `Threads` button is gone. On a phone, the thread list is the switcher tab
   `[data-wb-switch]` "Threads". Settings, Board and the theme moved into the **Menu** drawer (`#open-sidebar`). On a
   wide screen they sit at the rail's foot. Status items (`[data-scratchpad-status]`) moved into the Threads panel.
   Affected: backlog, budgets, config, packs, plugin-grants, plugins, traces, redesign, relay-pair, workbench and
   notifications.
2. **Docks are groups too.** Each side dock renders `[data-wb-group]`, `[data-wb-menu]` and `[data-wb-body]`, and the
   rail items are `[data-wb-tab]` with role `tab`, named Threads, Usage and Traces. As a result:
   1. `[data-wb-group]` counts 2 by default (layout-store: `expected 2 to equal 1`).
   2. `.first()` picks the 280 px dock (redesign: `expected 280 to be at least 1278`; the workbench drag aims at the
      dock: `[data-wb-overlay="right"]` never shows).
   3. live-tabs sends into the Threads dock body `p2`.
   4. `getByRole('tab', {name:'Usage'|'Traces'})` resolves to the inert rail item behind the Settings dialog
      (usage-settings, traces: `element is inert`).
3. **Real app bug: header controls overlap on a phone.** The `#open-branches` and `#wake-button` wrappers
   (`styles.anchor`, `display:inline-flex`, shrinkable) shrink to 12–16 px inside the 218 px header row. Their 44 px
   buttons then overlap, and `#wake-button` intercepts clicks on `#open-branches`. Measured with
   `getBoundingClientRect`: Branches div 12.6 px wide, wake div 16 px wide. Fix: `flex: 'none'` on both anchors.
4. **Real app bug: the phone wake menu covers its own toggle.** The phone sheet is `position:fixed; top:56px`. It
   assumes the header starts at 0, but the switcher strip now sits above it (header y = 53–105). The sheet covers
   `#wake-button` (y = 57–101), so the second click is intercepted (wake-menu.system:50). Fix: keep `fixed` with
   left/right 8px, and set `top:auto; margin-top:48px` so the sheet sits at its static place under the button. Measured
   after the fix: menu y = 105, the button stays clickable.
5. **Real app bug: Settings crashes with two plugin settings sections.** Foldkit throws `duplicate h.submodel slotId
   "Panels@panels#settings-sections-slot"`, and the page shows "Application Crash". Cause: in `main.ts`
   `settingsSections`, every plugin section reuses the one `settingsSlot` (`viewIn('settings-sections-slot')`).
   Workbench enables members and loads hello-panel, so it has two sections. Fix: one slot per item through the
   existing `slotIn`.
6. **Stale test premises.**
   1. plugins: the first todo onboarding step is now `config/profile` (from 847c50ad). Only the open step draws its
      Skip button, so `#onboarding-skip-harness-model-account` never appears.
   2. notifications: a thread open in any panel never wears a badge (`unreadCountFor`, 610913d0).
   3. redesign: Board shows only when backlog is on.
   4. upgrade: the gate line now has `serve ✓`.
   5. lkg: `startsWith('serve-')` now matches the shared `serve-ui-*.mjs` chunk, so storage fails before serve.
7. **Conformance.**
   1. `agentPresets.remove` is destructive but has `confirm: Schema.Boolean`. It needs `Schema.Literal(true)`.
   2. `agent-runtimes` (claude-code, codex) registers `runs.*` contributions but does not list `runs` in
      `requires.plugins`.
   3. `docs/reference/operations.md` then needs a regeneration.
8. **Load only, no code change.** These failed only in full runs at load average 35–43 on 10 cores. Other agents were
   running at the same time. Each passed alone: docs/serve, site, setup-web, docs-current (they need `main@origin`;
   9c355ba fixed the compute-microvm links), dsh-compat, agent-runtimes/external, events-cross-process, headless,
   page-cli, tool-context, attachments, code-intel/lsp, fleet/worker-loss and plugin-manager/grants.
   web.system passes alone in 38 s at load 35, but its budget is 25 s (see trap 4).

## 2. Files the executors must NOT touch

1. The other session's working-copy edits: `apps/web/src/web/{thread-panel,errors,shell-actions}.ts`,
   `apps/web/src/web/views/{thread-view,thread-list,thread-list-helpers}.ts`, `apps/web/src/dev.ts`,
   `plugins/webmcp/src/driver.ts`, `plugins/agent-loop/**`, `packages/runtime/src/exposure.ts`, `plans/28-*`,
   `.agents/skills/real-model-ui-qa`.
2. **Conflict flag: `apps/web/src/web/main.ts`** (chunk B, step B5) is also edited in the lead's working copy. The hunk
   is 2 lines at `settingsSections` and the `settingsSlot` declaration, and the other session has not touched those
   lines yet (checked: line 1121/1239 still read `settingsSlot`). The lead must integrate it consciously.
3. **Conflict flag: `apps/cli/src/profile.ts`** (chunk C) also differs in the lead's working copy. The hunk is one line
   in `agentRuntimesEntry.manifest`.
4. **Coordination: `notifications.system.test.ts`** (chunk A) tests the unread badge, which the other session is
   rewriting in `thread-list-helpers.ts` (`UnreadInboxRow`, `ThreadRowStatus`). The lead reruns it after that work
   lands.
5. Nothing in `packages/docklayout/**`.

## 3. Chunks (disjoint files; run A, B and C in parallel)

**Step 0, the shared helper (needed by A and B).** Both executors apply exactly the same hunk:
`git apply --include='apps/web/test/dev-session.ts' …/browser.patch`. Identical hunks merge cleanly in jj, and the
lead keeps one. It appends, after `text`:
`centerGroup = '[data-wb-center] [data-wb-group]'`, `isPhone(viewport)` (< 768, the docklayout `phoneQuery`),
`openThreads(page, viewport)` (phone: click `[data-wb-switch]` hasText `/^Threads$/u`; desktop: nothing),
`openMenu(page, viewport)` (phone: `click(page,'button','Menu')`), `openSettings(page, viewport)` (openMenu, click
Settings, wait for `getByRole('dialog')`) and `settingsTab(page, name)` (the `getByRole('dialog').getByRole('tab',
{name, exact:true})` click). Do not hand-retype it.

### Chunk A: executor 1, Settings and menu flows (10 test files)

Pattern: in each file below, replace the lines

```diff
-  if (phone(viewport)) yield* click(page, 'button', 'Threads')
-  yield* click(page, 'button', 'Settings')
-  yield* click(page, 'tab', 'X')
+  yield* openSettings(page, viewport)
+  yield* settingsTab(page, 'X')
```

Fix the imports, then delete any `click` import or local `const phone` that becomes unused (oxlint
`no-unused-vars` errors otherwise).

1. `apps/web/test/budgets.system.test.ts` (openBudgets): the pattern with `Budgets`. Drop the `click` import.
2. `apps/web/test/config.system.test.ts`: `openSettings(page, viewport)` only (no tab). Drop the local `phone`.
3. `apps/web/test/packs.system.test.ts`: the pattern with `Plugins`. Drop `click` and `phone`.
4. `apps/web/test/plugin-grants.system.test.ts`: the pattern with `Plugins`. Drop `phone`.
5. `apps/web/test/plugins.system.test.ts`: the pattern with `Plugins`. Drop `phone`. In addition, at line 86:
   `seeAttached(page, '#onboarding-skip-harness-model-account')` becomes
   `seeAttached(page, '#onboarding [data-step][data-status="todo"] [id^="onboarding-skip-"]')`.
6. `apps/web/test/traces.system.test.ts` (openTraces): the pattern with `Traces`.
7. `apps/web/test/usage-settings.system.test.ts`: both `page.getByRole('tab', …).last().click()` become
   `page.getByRole('dialog').getByRole('tab', { name: 'Usage'|'Traces', exact: true }).click()`.
8. `apps/web/test/backlog.system.test.ts:40`: `if (phone(viewport)) yield* click(page, 'button', 'Threads')` becomes
   `yield* openMenu(page, viewport)` (the Board is an app control).
9. `apps/web/test/relay-pair.system.test.ts:74`: `click(page, 'button', 'Threads')` becomes
   `openThreads(page, phone)`.
10. `apps/web/test/notifications.system.test.ts`:
    1. Delete the local `openSidebar` and the `Page` import.
    2. After `seeText(page, '#messages', 'It is up.')`, move the panel to a new thread so the first thread is not open:
       `pressKey(${modKey}+k)`, `fill('#palette-input','new thread')`, `press Enter`,
       `seeAttached('#thread-view[data-empty="true"]')`, then `openThreads(page, viewport)`. Add
       `const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'`.
    3. Raise the timeout from 25_000 to 60_000 and keep the comment that justifies it. Measured: 7 s when quiet,
       47 s at load 35.

Check: `node_modules/.bin/vitest run --project system <file>` for each of the 10 files, one at a time. Expect
`1 passed`.

### Chunk B: executor 2, layout selectors and the three app fixes

1. `apps/web/test/layout-store.system.test.ts`:
   1. Every `'[data-wb-group]'` becomes `centerGroup`.
   2. `'[data-wb-group][data-maximized]'` becomes `` `${centerGroup}[data-maximized]` ``.
   3. `'[data-wb-menu]'` and `'[data-wb-tab]'` become `` `${centerGroup} [data-wb-menu]` `` and
      `` `${centerGroup} [data-wb-tab]` ``.
   4. The first `[data-wb-open-kind="usage"]` (line 53) becomes `"thread"`. Usage is single-instance and already
      docked, so opening it adds no centre tab.
2. `apps/web/test/live-tabs.system.test.ts`: `bodies` uses `` `${centerGroup} [data-wb-body]` ``. The menu, tab and
   group selectors become centre-scoped, as in B1.
3. `apps/web/test/workbench.system.test.ts`:
   1. Scope with `centerGroup` as in B1: the tab title check, `tabs`, `box(page, centerGroup)`, `count(page,
      centerGroup)`, the selected tab, maximized, floating and `nth(1)`.
   2. The statusbar step: `if (isPhone) click 'Threads'` becomes `yield* openThreads(page, viewport)`.
   3. The Members step becomes `openSettings(page, viewport)` + `settingsTab(page, 'Members')`.
   4. Drop the `click` import.
4. `apps/web/test/redesign.system.test.ts`:
   1. `openSession(script, { env: { MAOCODE_WEB_ENABLE: 'backlog' } })`.
   2. `const openSidebar = openMenu(page, viewport)`.
   3. The width check measures `[data-wb-center]` against `[data-wb-center] [data-wb-group]`, not `#thread-view` and
      `[data-wb-group]`.
   4. The Settings tab loop uses `settingsTab(page, tab)`.
5. **App fix (bug 5, CONFLICT FLAG main.ts)** in `apps/web/src/web/main.ts` `settingsSections`:
   1. `settingsSlot(model, h, {…})` becomes ``slotIn(`settings-sections-slot:${item.id}`)(model, h, {…})``.
   2. Delete `const settingsSlot = children.panels.viewIn('settings-sections-slot')`.
   3. Fails before: workbench desktop-light times out on `getByRole('dialog')`, and a screenshot shows Foldkit's
      "duplicate h.submodel slotId".
6. **App fix (bug 3)**: `apps/web/src/web/views/wake-menu.ts` and `views/thread-branches-body.ts` both get
   `anchor: css.class({ position: 'relative', display: 'inline-flex', flex: 'none' })`. Fails before:
   thread-branches.system shows "`#wake-button` … subtree intercepts pointer events" on `#open-branches`.
7. **App fix (bug 4)**: in `wake-menu.ts` `styles.panel.phone`, replace
   `{ position: 'fixed', top: '56px', $raw: { right: '8px', left: '8px' }, width: 'auto' }` with
   `{ position: 'fixed', width: 'auto', $raw: { top: 'auto', right: '8px', left: '8px', marginTop: '48px' } }` and add a
   one-line comment that says why. Fails before: wake-menu.system:50 shows "`#wake-menu` … intercepts pointer events".

Check, one at a time: layout-store, live-tabs, workbench, redesign, thread-branches and wake-menu. Expect `1 passed`
each. Proving "before": run thread-branches or workbench on the base (`jj new main@origin`) before applying B5–B7.
Each must fail with the quoted message.

### Chunk C: executor 3, CLI, conformance and docs

1. `apps/cli/test/upgrade.system.test.ts:81`: the regex becomes `…storage ✓ {2}serve ✓ {2}migrations ✓$/mu`. The
   gate's `serve` stage is unconditional (`apps/cli/src/lkg/gate.ts:175`).
2. `apps/cli/test/lkg.system.test.ts` (the `serveChunk` find):
   `name => name.startsWith('serve-') && !name.startsWith('serve-ui-')`. The build has `serve-<hash>.mjs` and the
   shared `serve-ui-<hash>.mjs`.
3. `plugins/agent-presets/src/contracts.ts:152`: `confirm: Schema.Boolean` becomes `confirm: Schema.Literal(true)`.
   Delete the now-dead `if (!input.confirm) return …` line in `plugins/agent-presets/src/plugin.ts`, which named a
   nonexistent `--confirm` flag. The CLI sets it with `--yes`.
4. `apps/cli/src/profile.ts` `agentRuntimesEntry`: `requires: { plugins: ['agent-loop', 'runs'] }` (CONFLICT FLAG).
5. `node --run docs:build` (about 45 s). Expected diff: only `docs/reference/operations.md` (`--confirm` becomes
   `--yes`). Commit it.

Checks: `vitest run --project system packages/conformance/test/builtins.system.test.ts` gives `1 passed` (it fails
before: `expected { …(5) } to deeply equal { …(2) }`). Then `apps/cli/test/upgrade.system.test.ts`,
`apps/cli/test/lkg.system.test.ts` (70 s) and `docs/test/docs-current.system.test.ts`.
`vitest run --project unit plugins/agent-presets` must pass.

## 4. Done criteria (lead, after integrating A, B and C)

1. `jj restore poc/interop/src/python/__pycache__`: the system tests rewrite these `.pyc` files. Never commit them.
2. `node --run typecheck` exits 0. The scratch run exited 0 in 3.6 s.
3. `node_modules/.bin/oxlint <changed .ts files>` reports 0 errors. The remaining warnings in `profile.ts` predate this
   work. Also run `node --run lint`.
4. `node_modules/.bin/oxfmt --check <changed files>` is clean.
5. `node --run test:unit` is green.
6. `node --run test:system` on a **quiet machine** (`uptime` load below ~12). Expected: 0 failed. Any failure, rerun it
   alone. If it passes alone, it is load (§1.8).
7. plans/17: close BS1 and BS3 with the evidence line. Add the three app bugs as fixed, and the follow-up below.

## 5. Traps

1. Use `node --run …` or `node_modules/.bin/vitest`, not `pnpm run`. pnpm reinstalls the workspace and blocks.
2. Web system files boot Vite and Chromium, 15–70 s each. Run them one at a time. A full run at load 35+ times out
   tests that pass alone. That includes 2 s-default tests (dsh-compat apply-patch and mermaid, lsp) and web.system's
   25 s budget (38 s at load 35). Do not raise budgets to hide load. If the quiet full run still fails one of them,
   give that test an explicit timeout with a reason. Suggested: `10_000` for dsh-compat:201/218 and `60_000` for
   web.system:153, the same budget as its sibling web files.
3. `seeText` and `seeAttached` wait with `timeout: 0`, so a hung step shows up only as the test timeout, with no
   selector. To debug, temporarily pass `timeout: 12000` to see the stuck selector. Do not commit that.
4. On a phone, `[data-wb-switch]` items scroll horizontally: "New thread" sits at x = 415 > 390. Playwright scrolls,
   but a screenshot will not show it.
5. `getByRole('tab', {name})` also matches the rail's Usage, Traces and Threads tabs. Always scope Settings tabs to
   the dialog (`settingsTab`).
6. The agent-workspace tool based `agent-p-browser` on `0e20f893`, not on main@origin. Check `jj log -r @-` and run
   `jj new main@origin` before testing. The docs tests fail on the older base.

## 6. Follow-ups (not needed for green, for plans/17 or a later task)

1. The same stale phone `top` offset after the redesign is in `thread-branches-body.ts:120` (56px),
   `thread-context-body.ts:158` (56px) and `picker.ts:101` (60px). These sheets cover the phone header. Apply the B7
   approach or anchor them under the header.
2. `web.system.test.ts` keeps its own `openSidebar` and `openMenu`. Switch it to the shared helpers in a cleanup.
3. Desktop header: `#thread-title` is 1 px wide on desktop (the actions row takes 903 px), so the title is invisible.
   Worth a UI look in `thread-panel.ts`, which the other session owns.
