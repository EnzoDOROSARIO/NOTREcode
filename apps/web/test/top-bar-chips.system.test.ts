import { assert, describe, it } from '@effect/vitest'
import { invokeOperation, jj } from '@maocode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema, Schedule } from 'effect'
import { railOfferedKey } from '../src/web/shell/rail-offers.ts'
import { openSession, platform, seeAttached, seeText, type Viewport, waitStep } from './dev-session.ts'

/**
 * DSH's top bar over a working thread (owner round 5, r5-img6), on the real dev app with real data: a scratch JJ project,
 * a thread with its own workspace holding two revisions with changes, a three-step plan one step in, and two running
 * processes of the thread on named ports. Each chip is its owning plugin's slot item:
 *
 * 1. start group (`thread.header.lead`): processes' "2 ports" (agent-plan's "1/3 done" moved to the context column's
 *    Plan card, owner rounds 38 and 39: its `progressChip` is off by default);
 * 2. end group (`thread.header.actions`, before the ⋯): reviews' "+N −M", workspace-jj's "↑ 2 to land"; Open in editor
 *    waits in the ⋯ (`placement: 'menu'`) and the workspace is the meter line's "Own workspace" (owner round 38).
 *
 * Every value comes from the operations the chips read (`todos.get`, `processes.list`, `reviews.threadDiff`,
 * `workspaces.status`); the fixture writes through the same door the page uses (`workspaces.create`, `todos.write`,
 * `processes.start` with the thread named). Screenshots under `apps/web/artifacts/top-bar/` with `MAOCODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const viewports: ReadonlyArray<Viewport> = [desktop, { name: 'phone', width: 390, height: 844, touch: true }]

const title = 'Top bar scratch thread'

/** A real JJ repository with `main` on its base and an empty working copy above it. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-top-bar-chips-' })
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(project, { recursive: true })
  yield* jj({ args: ['git', 'init'], cwd: project })
  yield* fs.writeFileString(path.join(project, 'app.ts'), 'export const app = 1\nexport const name = "app"\n')
  yield* jj({ args: ['describe', '-m', 'base'], cwd: project })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: project })
  yield* jj({ args: ['new'], cwd: project })
  return project
})

const Created = Schema.Struct({ id: Schema.String })
const CreatedWorkspace = Schema.Struct({ path: Schema.String })

/** The dev server's door, as the page's own connection calls it. */
const door = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="maocode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="maocode-token"]').getAttribute('content'))
    assert.isNotNull(server, 'the page carries its transport URL')
    assert.isNotNull(token, 'the page carries its token')
    return (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
  })

/**
 * The working thread, through the app's own operations: its workspace with one described revision and edits in the
 * working copy (two revisions to land), a plan one step in, and two processes of the thread on named ports.
 */
const fixture = (page: Page, project: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const call = yield* door(page)
    const decode = <A>(schema: Schema.Codec<A, unknown>, body: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body)
    const thread = (yield* decode(Created, yield* call('threads.create', { title, project }))).id
    yield* call('messages.send', { thread, parts: [{ _tag: 'Text', text: title }] })
    const workspace = (yield* decode(CreatedWorkspace, yield* call('workspaces.create', { thread, project }))).path
    yield* fs.writeFileString(path.join(workspace, 'app.ts'), 'export const app = 2\nexport const name = "app"\nexport const ready = true\n')
    yield* jj({ args: ['describe', '-m', 'feat: the app is ready'], cwd: workspace })
    yield* jj({ args: ['new'], cwd: workspace })
    yield* fs.writeFileString(path.join(workspace, 'notes.md'), '# Notes\n\nOne.\nTwo.\n')
    yield* call('todos.write', {
      threadId: thread,
      todos: [
        { content: 'Read the bug', status: 'completed' },
        { content: 'Fix the bug', status: 'in_progress' },
        { content: 'Prove it', status: 'pending' },
      ],
    })
    // Nothing outlives the test: the thread's processes stop, and the supervisor with them, before the dev server goes.
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        for (const name of ['web', 'api']) yield* call('processes.stop', { name: `top-bar-${name}` }).pipe(Effect.ignore)
        yield* call('processes.shutdown', { confirm: true }).pipe(Effect.ignore)
      }),
    )
    for (const [name, port] of [
      ['web', 41_730],
      ['api', 41_731],
    ] as const)
      yield* call('processes.start', { name: `top-bar-${name}`, command: 'sleep 600', cwd: workspace, ports: { [name]: port }, thread })
    return { thread, workspace }
  })

/**
 * A stub `zed` in front of the real PATH: `host.editors` finds it (and only it, for Zed), and picking Zed writes the argv
 * it was given to a file the test reads — proving the launch reached the editor command with the thread's workspace.
 */
const stubEditor = (project: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const bin = path.join(project, 'bin')
    const argv = path.join(project, 'zed-argv.txt')
    yield* fs.makeDirectory(bin, { recursive: true })
    yield* fs.writeFileString(path.join(bin, 'zed'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${argv}"\nexit 0\n`)
    yield* fs.chmod(path.join(bin, 'zed'), 0o755)
    return { bin, argv }
  })

/**
 * A project in JJ gives the VCS graph kind its rail tab once per device, without showing it (53b4eb75a), and the offer
 * puts back the tab the rail showed (cecadf345). The device's record is the signal the offer settled, not the tab: an
 * offer made before a reload is not made again, and the reloaded layout may not hold its tab.
 */
const railOffered = (page: Page) =>
  Effect.promise(() => page.waitForFunction(key => (globalThis.localStorage.getItem(key) ?? '').includes('"vcs-history"'), railOfferedKey, { timeout: 45_000 }))

/**
 * Opens the fixture's thread from the list into the main area, as a person does: a reload lists the thread the fixture
 * made, and the left rail shows the list (the project's Version control tab may hold the dock first).
 */
const openThread = (page: Page, viewport: Viewport, thread: string) =>
  Effect.gen(function* () {
    if (viewport.width < 768) {
      // A phone shows one panel: the drawer's thread row opens the thread in it.
      yield* Effect.promise(() => page.reload())
      yield* seeAttached(page, '#connection[data-status="connected"]')
      // The thread opens after the rail offer, so the offer cannot move the page while the thread opens.
      yield* railOffered(page)
      const shown = page.locator(`[data-thread-panel="${thread}"] #thread-title`, { hasText: title })
      // The drawer's row arrives with the list's first page; a press before it lands is pressed again.
      for (let attempt = 0; attempt < 3; attempt++) {
        yield* Effect.promise(() => page.locator('#open-sidebar').first().click())
        yield* Effect.promise(() => page.locator(`#drawer-thread-${thread}`).first().click())
        const opened = yield* Effect.promise(() =>
          shown.waitFor({ timeout: 10_000 }).then(
            () => true,
            () => false,
          ),
        )
        if (opened) return
      }
      yield* seeText(page, `[data-thread-panel="${thread}"] #thread-title`, title)
      return
    }
    yield* Effect.promise(() => page.reload())
    yield* seeAttached(page, '#connection[data-status="connected"]')
    // Read the rail after the offer settled.
    yield* railOffered(page)
    // The rail's Threads tab shows the list; pressed while it is already shown, it would fold the sidebar instead.
    const threadsTab = page.locator('[data-wb-rail="left"] [data-wb-rail-item]', { hasText: 'Threads' }).first()
    // The rail may still be putting its tab back when read: press until the list is shown, waiting on it after each press.
    yield* Effect.promise(async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const shown = await page
          .locator('#threads')
          .waitFor({ state: 'attached', timeout: attempt === 0 ? 1_000 : 5_000 })
          .then(
            () => true,
            () => false,
          )
        if (shown) return
        await threadsTab.click()
      }
    })
    yield* Effect.promise(() => page.locator('#threads li[data-thread] button', { hasText: title }).first().click())
    yield* seeAttached(page, `[data-thread-panel="${thread}"] #thread-title`)
  })

/** Waits until the list a chip opened is placed under that chip, not at the page's corner. */
const placedUnder = (page: Page, selectors: { readonly chip: string; readonly popup: string }) =>
  Effect.promise(() =>
    page
      .waitForFunction(
        ({ chip, popup }) => {
          const button = document.querySelector(chip)?.getBoundingClientRect()
          const list = document.querySelector(popup)?.getBoundingClientRect()
          if (button === undefined || list === undefined) return false
          return list.top >= button.bottom - 1 && Math.abs(list.left - button.left) < 40
        },
        selectors,
        { timeout: 10_000 },
      )
      .catch(async (error: unknown) => {
        const boxes = await page.evaluate(
          ({ chip, popup }) => [
            document.querySelector(chip)?.getBoundingClientRect().toJSON(),
            document.querySelector(popup)?.getBoundingClientRect().toJSON(),
          ],
          selectors,
        )
        throw new Error(`${selectors.popup} is not placed under ${selectors.chip}: ${JSON.stringify(boxes)}`, { cause: error })
      }),
  )

/** Each chip's box, the ⋯ and the bar, measured where the page drew them. */
const measure = (page: Page, thread: string) =>
  Effect.promise(() =>
    page.evaluate(scope => {
      const panel = document.querySelector(`[data-thread-panel="${scope}"]`)
      const box = (selector: string) => {
        const element = panel?.querySelector(selector) ?? null
        if (element === null) return null
        const rect = element.getBoundingClientRect()
        return { left: rect.left, right: rect.right, top: rect.top, height: rect.height, visible: rect.width > 0 && rect.height > 0 }
      }
      return {
        plan: box('#plan-progress'),
        ports: box('#ports-chip'),
        open: box('#open-in-editor'),
        diff: box('#diff-stat'),
        workspace: box('[data-workspace-place]:not([data-workspace-place="none"])'),
        land: box('[data-land]'),
        menu: box('#thread-menu'),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }
    }, thread),
  )

const text = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().innerText())

/** The phone header's one line: its height, the title's box, the ⋯ buttons it draws and the chips still in it. */
const phoneHeader = (page: Page, thread: string) =>
  Effect.promise(() =>
    page.evaluate(scope => {
      const header = document.querySelector(`[data-thread-panel="${scope}"] header`)
      const drawn = (element: Element) => element.getClientRects().length > 0
      const rect = (element: Element | null | undefined) => {
        const box = element?.getBoundingClientRect()
        return box === undefined ? null : { top: box.top, bottom: box.bottom, width: box.width }
      }
      return {
        height: header?.getBoundingClientRect().height ?? 0,
        title: rect(header?.querySelector('[id$="thread-title"]')),
        menu: rect(header?.querySelector('[aria-label="Thread actions"]')),
        mores: [...(header?.querySelectorAll('[aria-label="Thread actions"], [aria-label="More thread actions"]') ?? [])].filter(drawn).length,
        chips: [...(header?.querySelectorAll('#plan-progress, #ports-chip, #diff-stat, [data-land]') ?? [])].filter(drawn).length,
      }
    }, thread),
  )

/** Each chip's box inside the thread's ⋯ menu. */
const menuChips = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() =>
      ['#ports-chip', '#diff-stat', '[data-land]'].map(selector => {
        const element = document.querySelector(`[data-tab-menu-chips] ${selector}`)
        return { selector, height: element?.getBoundingClientRect().height ?? 0 }
      }),
    ),
  )

describe("web: DSH's top bar chips", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the ports lead the bar, the diff stat and the workspace end it, each from its own plugin',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* makeProject
          const editor = yield* stubEditor(project)
          const { open, paths, pageErrors } = yield* openSession(JSON.stringify([]), {
            devArgs: ['--project', project],
            // The page is the owner's, as `mao serve` on loopback makes it: only the owner may open a window here.
            env: { PATH: `${editor.bin}:${globalThis.process?.env.PATH ?? ''}`, MAOCODE_WEB_OWNER: '1' },
          })
          if (globalThis.process?.env.MAOCODE_SCREENSHOTS === '1') yield* fs.makeDirectory(path.join(paths.artifacts, 'top-bar'), { recursive: true })
          let thread = ''

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            if (thread === '') {
              const made = yield* fixture(page, project)
              thread = made.thread
            }
            yield* openThread(page, viewport, thread)
            if (viewport.name === 'phone') {
              // DSH's phone top bar: one line, the drawer, the whole title, the pinned marks and one ⋯; every chip folds
              // into that menu, the diff stat first (the title keeps its room, owner round 38).
              const threadMenu = page.locator(`[data-thread-panel="${thread}"] [aria-label="Thread actions"]`)
              yield* Effect.promise(() => threadMenu.click())
              yield* seeAttached(page, '[data-tab-menu-chips] #diff-stat')
              yield* seeAttached(page, '[data-tab-menu-chips] [data-land="2"]')
              yield* seeAttached(page, '[data-tab-menu-item="pin"]')
              // Replay's button leaves the phone's line for the ⋯, so the title keeps its room.
              yield* seeAttached(page, '[data-tab-menu-item="replay"]')
              // Each chip's code is loaded now: one still drawn in the header would show there.
              yield* Effect.promise(() => page.keyboard.press('Escape'))
              yield* waitStep({ page, step: 'the ⋯ menu closes', locator: page.locator('[data-tab-menu]'), state: 'detached' })
              const header = yield* phoneHeader(page, thread)
              yield* paths.shoot(page, 'top-bar/phone-00-header.png')
              assert.strictEqual(header.chips, 0, 'no chip stays in the phone header')
              assert.strictEqual(header.mores, 1, 'one ⋯ for the thread')
              assert.isAtMost(Math.round(header.height), 53, `the header is one line (${Math.round(header.height)} px)`)
              assert.isNotNull(header.title)
              assert.isNotNull(header.menu)
              if (header.title === null || header.menu === null) return
              assert.isAtLeast(Math.round(header.title.width), 200, `the title reads (${Math.round(header.title.width)} px)`)
              assert.isBelow(Math.abs(header.title.top - header.menu.top), 12, 'the title and the ⋯ share the line')
              yield* Effect.promise(() => threadMenu.click())
              // The keyboard reaches the chips: Tab goes to the first, the menu stays open, Shift+Tab comes back round.
              yield* seeAttached(page, '[data-tab-menu-chips] #diff-stat')
              yield* Effect.promise(() => page.keyboard.press('Tab'))
              yield* Effect.promise(() =>
                page.waitForFunction(() => document.activeElement?.closest('[data-tab-menu-chips]') !== null, undefined, { timeout: 5_000 }),
              )
              yield* seeAttached(page, '[data-tab-menu-item="pin"]')
              yield* Effect.promise(() => page.keyboard.press('Shift+Tab'))
              yield* Effect.promise(() =>
                page.waitForFunction(() => document.activeElement?.closest('[data-tab-menu]') !== null, undefined, { timeout: 5_000 }),
              )
            }

            // Every chip from its own plugin's read, with the fixture's numbers.
            yield* seeText(page, '#ports-chip', '2 ports')
            yield* seeAttached(page, '#diff-stat')
            yield* seeAttached(page, '[data-land="2"]')
            assert.match(yield* text(page, '#diff-stat'), /^\+\d+ −\d+$/u)
            // dshfiles' meter line names where the thread works; the header keeps only Land.
            assert.strictEqual((yield* text(page, '[data-part="meter-line"] [data-workspace-place]')).replace(/\s+/gu, ' ').trim(), 'Own workspace')
            assert.strictEqual((yield* text(page, '[data-land="2"]')).replace(/\s+/gu, ' ').trim(), '2 to land')
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-land="2"]').getAttribute('aria-label')), 'Land 2 revisions into main')
            assert.match((yield* Effect.promise(() => page.locator('#diff-stat').getAttribute('data-tip'))) ?? '', /^2 files changed against main/u)

            const bar = yield* measure(page, thread)
            assert.isAtMost(bar.overflow, 0, `the page never pans sideways (${bar.overflow} px)`)
            if (viewport.name === 'desktop') {
              yield* paths.shoot(page, 'top-bar/desktop-01-chips.png')
              assert.isNull(bar.plan, 'the plan step left the header for the context column')
              assert.isNotNull(bar.ports)
              assert.isNotNull(bar.diff)
              assert.isNotNull(bar.workspace)
              assert.isNotNull(bar.menu)
              if (bar.ports === null || bar.diff === null || bar.workspace === null || bar.menu === null) return
              // DSH's order: the start group, a gap, then the diff and the workspace right before the ⋯.
              assert.isBelow(bar.ports.right + 200, bar.diff.left, 'a gap parts the start group from the end group')
              assert.isNull(bar.open, 'Open in editor waits in the ⋯')
              assert.isNotNull(bar.land)
              if (bar.land === null) return
              assert.isBelow(bar.diff.right, bar.land.left + 1, 'the diff stat sits before Land')
              assert.isBelow(bar.land.right, bar.menu.left + 1, 'Land sits before the ⋯')
              assert.isAbove(bar.workspace.top, bar.menu.top + 100, 'Own workspace is on the meter line under the composer')
              for (const chip of [bar.ports, bar.diff, bar.land]) assert.strictEqual(Math.round(chip.height), 28, 'a quiet 28 px chip')

              // ⋯ › Open · ⌄: picking an editor starts it on the thread's workspace folder (the stub records the argv).
              yield* Effect.promise(() => page.locator(`[data-thread-panel="${thread}"] [aria-label="Thread actions"]`).click())
              yield* seeAttached(page, '[data-tab-menu-chips] #open-in-editor')
              yield* Effect.promise(() => page.locator('[data-tab-menu-chips] #open-in-editor-menu-trigger').click())
              yield* seeAttached(page, '[role="menuitem"]:has-text("Zed")')
              yield* paths.shoot(page, 'top-bar/desktop-05-open-menu.png')
              yield* Effect.promise(() => page.locator('[role="menuitem"]:has-text("Zed")').first().click())
              // The stub writes its argv as it starts: a bounded wait on that file, the signal the launch reached it.
              const argv = yield* fs.readFileString(editor.argv).pipe(
                Effect.retry({ schedule: Schedule.spaced('100 millis'), times: 50 }),
                Effect.catch(() =>
                  Effect.promise(() => page.locator('#open-in-editor').getAttribute('data-tip')).pipe(
                    Effect.flatMap(tip => Effect.die(new Error(`the stub editor never started; the Open button says: ${tip ?? '(nothing)'}`))),
                  ),
                ),
              )
              assert.include(argv, 'thread-', 'the editor was told to open the thread workspace')
              yield* Effect.promise(() => page.keyboard.press('Escape'))

              // The ports open their Open links.
              yield* Effect.promise(() => page.locator('#ports-chip').click())
              yield* seeAttached(page, '[data-port="41730"][target="_blank"]')
              yield* placedUnder(page, { chip: '#ports-chip', popup: '[aria-label="Ports"]' })
              assert.match((yield* Effect.promise(() => page.locator('[data-port="41731"]').getAttribute('href'))) ?? '', /:41731$/u)
              yield* paths.shoot(page, 'top-bar/desktop-03-ports.png')
              yield* Effect.promise(() => page.keyboard.press('Escape'))

              // The diff stat opens the Review panel on the thread's change set.
              yield* Effect.promise(() => page.locator('#diff-stat').click())
              yield* seeText(page, '[data-review-panel]', 'notes.md')
              yield* paths.shoot(page, 'top-bar/desktop-04-review.png')
            } else {
              // A phone keeps every chip in the ⋯ a 44 px target, above the thread's own entries.
              for (const chip of yield* menuChips(page)) assert.isAtLeast(chip.height, 44, `${chip.selector} is a 44 px target in the menu`)
              yield* paths.shoot(page, 'top-bar/phone-01-chips.png')
              // A chip in the menu works as it does in the bar: the diff stat opens the Review panel.
              yield* Effect.promise(() => page.locator('[data-tab-menu-chips] #diff-stat').click())
              yield* seeText(page, '[data-review-panel]', 'notes.md')
            }
            yield* Effect.promise(() => page.close())
          }

          // Land, last: its confirmation lists what lands, and Own workspace reads "on main" after it moved the base.
          {
            const page = yield* open(desktop)
            yield* openThread(page, desktop, thread)
            yield* Effect.promise(() => page.locator('[data-land="2"]').click())
            yield* seeText(page, '#page-dialog', 'Rebases onto main, then moves it. Nothing is pushed.')
            yield* paths.shoot(page, 'top-bar/desktop-06-land-confirm.png')
            yield* Effect.promise(() => page.locator('#page-dialog-confirm').click())
            yield* Effect.promise(() =>
              page.waitForFunction(
                () =>
                  document.querySelector('[data-workspace-place]:not([data-workspace-place="none"])')?.getAttribute('aria-label')?.endsWith('on main') === true,
                undefined,
                { timeout: 30_000 },
              ),
            )
            yield* seeAttached(page, '[data-workspace-chip="landed"]')
            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process on a scratch jj repository, Chromium, two viewports and two supervised processes.
      240_000,
    )
  })
})
