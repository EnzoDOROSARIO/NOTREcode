import { assert, describe, it } from '@effect/vitest'
import { runChild } from '@notrecode/kernel-test/child'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { fill, notreCli, openSession, platform, pressKey, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * R13-H (owner 2026-12-04): "if user selected something explicitly then stay on the selected one; otherwise default
 * either to none or to the focused thread". The VCS graph follows the thread the chrome acts on; a repository picked in
 * its picker sticks while other threads are focused, lives in the address bar (`p.vcs-history.<panel>.root`), and survives a
 * reload and the phone layout's redraw.
 *
 * Screenshots under `plugins/workspace/artifacts/` (desktop and phone) with `NOTRECODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 900 }
const phone = { width: 390, height: 844 }

const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const identity = {
  GIT_AUTHOR_NAME: 'Notrecode Test',
  GIT_AUTHOR_EMAIL: 'test@notrecode.local',
  GIT_COMMITTER_NAME: 'Notrecode Test',
  GIT_COMMITTER_EMAIL: 'test@notrecode.local',
}

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(runChild({ command: 'git', args: ['-c', 'commit.gpgsign=false', ...args], cwd, env: identity }), run =>
    run.exitCode === 0 ? Effect.succeed(run.stdout.trim()) : Effect.die(new Error(`git ${args.join(' ')} failed in ${cwd}: ${run.stderr}`)),
  )

/** Three git repositories, each with one commit naming it. */
const makeRepositories = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const parent = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vcs-follow-' }))

  const make = (name: string) =>
    Effect.gen(function* () {
      const folder = path.join(parent, name)
      yield* fs.makeDirectory(folder, { recursive: true })
      yield* git(folder, ['init', '-b', 'main'])
      yield* fs.writeFileString(path.join(folder, 'README.md'), `${name}\n`)
      yield* git(folder, ['add', '-A'])
      yield* git(folder, ['commit', '--no-verify', '-m', `feat: the ${name} repository`])

      return folder
    })
  return { alpha: yield* make('alpha'), beta: yield* make('beta'), gamma: yield* make('gamma') }
})

const visiblePanel = '[data-wb-center] [role="tabpanel"]:visible'

const attachedWithin = (page: Page, selector: string, timeout: number) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .waitFor({ state: 'attached', timeout })
      .then(
        () => true,
        () => false,
      ),
  )

const paletteWith = (page: Page, row: { readonly query: string; readonly value: string }) =>
  Effect.gen(function* () {
    const selector = `#palette-list [data-value="${row.value}"]`
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!(yield* attachedWithin(page, '#palette-input', 20_000))) {
        yield* pressKey(page, `${modKey}+k`)
        continue
      }
      yield* fill(page, '#palette-input', row.query)
      if (yield* attachedWithin(page, selector, 20_000)) return selector
    }
    yield* seeVisible(page, selector, 60_000)

    return selector
  })

/** Starts a thread in `folder` from the visible new-thread page's folder chip (the start bar under the composer), saying `text`, and waits for `answer`. */
const startThread = (page: Page, options: { readonly folder: string; readonly text: string; readonly answer: string }) =>
  Effect.gen(function* () {
    const chip = page.locator(`${visiblePanel} [data-project-chip]`).first()
    yield* Effect.promise(() => chip.waitFor({ state: 'visible', timeout: 30_000 }))
    yield* Effect.promise(() => chip.click())
    yield* Effect.promise(() => page.locator(`[data-folder-option="pick:${options.folder}"]`).click())
    yield* seeVisible(page, `${visiblePanel} [data-project-chip="${options.folder}"]`, 10_000)
    const draft = page.locator(`${visiblePanel} #message-draft`).first()
    yield* Effect.promise(() => draft.fill(options.text))
    yield* Effect.promise(() => draft.press('Enter'))
    yield* seeText(page, `${visiblePanel} #messages`, options.answer)
  })

const tab = (page: Page, text: string) => page.locator('[data-wb-center] [data-wb-tab]', { hasText: text }).first()

const graph = '#vcs-history-panel[data-vcs="git"]'

/** The graph's tab in the left rail: the kind asks for one (`rail: true`), and the palette opens that one. */
const railGraph = '[data-wb-rail="left"] [data-wb-rail-item]:has-text("VCS")'

/**
 * Shows the graph's rail tab unless the sidebar already draws it. A tab the layout restored draws its panel a moment
 * later, and pressing a selected rail tab folds the sidebar: wait for the drawing, and press only an unselected tab.
 */
const showGraph = (page: Page) =>
  Effect.gen(function* () {
    if (yield* attachedWithin(page, graph, 10_000)) return
    if (yield* attachedWithin(page, `${railGraph}[aria-selected="true"]`, 500)) return
    yield* Effect.promise(() => page.locator(railGraph).first().click())
  })

/** Shows the thread tab named `text`; the rail's graph beside it reads what that focus left it. */
const focusThenGraph = (page: Page, text: string) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => tab(page, text).click())
    yield* showGraph(page)
  })

const seeRoot = (page: Page, root: string) => seeVisible(page, `${graph}[data-vcs-root="${root}"] [data-vcs-rows]`, 60_000)

describe('the VCS graph follows the focused thread unless a repository is picked', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'focus A reads A, focus B reads B; a picked C stays while A is focused, after a reload and on a phone',
      () =>
        Effect.gen(function* () {
          const { alpha, beta, gamma } = yield* makeRepositories
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const session = yield* openSession(JSON.stringify([{ text: ['Answer A.'] }, { text: ['Answer B.'] }]), {
            artifacts: path.resolve(import.meta.dirname, '..', 'artifacts'),
          })
          if (globalThis.process?.env.NOTRECODE_SCREENSHOTS === '1') yield* fs.makeDirectory(path.join(session.paths.artifacts, 'vcs-r13'), { recursive: true })
          for (const folder of [gamma, beta, alpha]) yield* notreCli(session.home, ['projects', 'add', folder])
          const page = yield* session.openAt(desktop, '/')
          yield* seeAttached(page, '#connection[data-status="connected"]')

          yield* startThread(page, { folder: alpha, text: 'Thread A', answer: 'Answer A.' })
          yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
          yield* startThread(page, { folder: beta, text: 'Thread B', answer: 'Answer B.' })

          // Opened with thread B focused: the graph reads B's repository and says so in its picker.
          const selector = yield* paletteWith(page, { query: 'Open VCS graph', value: 'action:panel.open:vcs-history' })
          yield* Effect.promise(() => page.locator(selector).first().click())
          yield* seeRoot(page, beta)
          const picker = page.locator(`${graph} [data-select-field="vcs-history-root"]`).first()
          assert.include(yield* Effect.promise(() => picker.innerText()), 'Focused thread · beta')
          yield* session.paths.shoot(page, 'vcs-r13/desktop-04-follows-focused.png')

          // Focus thread A: the graph follows it.
          yield* focusThenGraph(page, 'Thread A')
          yield* seeRoot(page, alpha)

          // Pick C: it sticks while thread B is focused, and the address bar carries it for this panel.
          yield* Effect.promise(() => picker.click())
          yield* seeVisible(page, '[data-select-option="vcs-history-root"][data-value="follow"]')
          // The kit places the list under its trigger once it measured it: shoot it there, not at the viewport's corner.
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => {
                const option = document.querySelector('[data-select-option="vcs-history-root"][data-value="follow"]')?.getBoundingClientRect()
                const trigger = document.querySelector('#vcs-history-panel [data-select-field="vcs-history-root"]')?.getBoundingClientRect()
                return option !== undefined && trigger !== undefined && option.top >= trigger.bottom
              },
              null,
              { timeout: 5_000 },
            ),
          )
          yield* session.paths.shoot(page, 'vcs-r13/desktop-05-picker-follow.png')
          yield* Effect.promise(() => page.locator(`[data-select-option="vcs-history-root"][data-value="${gamma}"]`).click())
          yield* seeRoot(page, gamma)
          yield* focusThenGraph(page, 'Thread B')
          yield* seeRoot(page, gamma)
          const carried = yield* Effect.promise(() =>
            page.evaluate(() =>
              [...new URL(location.href).searchParams].filter(([name]) => /^p\.vcs-history\.p\d+\.root$/u.test(name)).map(([, value]) => value),
            ),
          )
          assert.deepStrictEqual(carried, [gamma], 'the pick is this panel’s own parameter (`p.vcs-history.<panel>.root`)')
          yield* session.paths.shoot(page, 'vcs-r13/desktop-06-picked-sticks.png')

          // A reload keeps it, once the layout holding the graph's tab is stored (a reload before that boots the stored one).
          yield* seeAttached(page, '[data-wb-root][data-wb-saved="true"]')
          yield* Effect.promise(() => page.reload())
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* showGraph(page)
          yield* seeRoot(page, gamma)

          // The phone layout draws the panel anew: still C. The drawn panel is marked first, so the check waits for the new one.
          yield* Effect.promise(() => page.evaluate(() => document.querySelector('#vcs-history-panel')?.setAttribute('data-test-desktop', '')))
          yield* Effect.promise(() => page.setViewportSize(phone))
          // A phone shows one pane, the thread: the palette brings the rail's graph forward, its pick kept.
          if (!(yield* attachedWithin(page, `${graph}:not([data-test-desktop])`, 10_000))) {
            const onPhone = yield* paletteWith(page, { query: 'Open VCS graph', value: 'action:panel.open:vcs-history' })
            yield* Effect.promise(() => page.locator(onPhone).first().click())
          }
          yield* seeVisible(page, `${graph}:not([data-test-desktop])[aria-busy="false"][data-vcs-root="${gamma}"] [data-vcs-rows]`, 60_000)
          const overflow = yield* Effect.promise(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
          assert.isAtMost(overflow, 0)
          yield* session.paths.shoot(page, 'vcs-r13/phone-02-picked-sticks.png')

          // Follow focused thread: the graph follows focus again.
          yield* Effect.promise(() => page.setViewportSize({ width: desktop.width, height: desktop.height }))
          yield* showGraph(page)
          yield* Effect.promise(() => picker.click())
          yield* Effect.promise(() => page.locator('[data-select-option="vcs-history-root"][data-value="follow"]').click())
          yield* seeVisible(page, `${graph} [data-select-field="vcs-history-root"]:has-text("Focused thread")`, 30_000)
          yield* focusThenGraph(page, 'Thread B')
          yield* seeRoot(page, beta)
          assert.deepStrictEqual(session.pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium, two scripted turns, three CLI writes, a reload and the lazy panel chunk.
      300_000,
    )

    // R13-L (the NOTREcode lead's decision): a server started with an explicit `--project` is read when no thread is
    // focused, named "Server project" in the picker, which stays one click away.
    it.effect(
      'with no thread focused, a server started with --project reads that repository and labels it Server project',
      () =>
        Effect.gen(function* () {
          const { gamma } = yield* makeRepositories
          const path = yield* Path.Path
          const session = yield* openSession(JSON.stringify([]), {
            devArgs: ['--project', gamma],
            artifacts: path.resolve(import.meta.dirname, '..', 'artifacts'),
          })
          const page = yield* session.openAt(desktop, '/')
          yield* seeAttached(page, '#connection[data-status="connected"]')
          const selector = yield* paletteWith(page, { query: 'Open VCS graph', value: 'action:panel.open:vcs-history' })
          yield* Effect.promise(() => page.locator(selector).first().click())
          yield* seeRoot(page, gamma)
          const picker = page.locator(`${graph} [data-select-field="vcs-history-root"]`).first()
          assert.include(yield* Effect.promise(() => picker.innerText()), 'Server project · gamma')
          assert.isFalse(yield* Effect.promise(() => picker.isDisabled()), 'the picker stays one click away')
          yield* session.paths.shoot(page, 'vcs-r13/desktop-08-server-project.png')
          assert.deepStrictEqual(session.pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium and the lazy panel chunk.
      180_000,
    )
  })
})
