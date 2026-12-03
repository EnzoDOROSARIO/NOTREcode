import { assert, describe, it } from '@effect/vitest'
import { jj } from '@maocode/kernel-test/child'
import { Effect, FileSystem, Path } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from './dev-session.ts'

/**
 * DSH's top bar over the thread (owner round 4, r4-img8): the workspace chip (workspace-jj's header item) names where the
 * thread works and opens its history; the bar ends with the right panel's toggle.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

/** A real JJ repository: a thread started in it gets its own workspace. */
const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const project = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-top-bar-' })
  yield* jj({ args: ['git', 'init'], cwd: project })
  yield* fs.writeFileString(path.join(project, 'README.md'), 'base\n')
  yield* jj({ args: ['describe', '-m', 'base'], cwd: project })
  yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: project })
  yield* jj({ args: ['new'], cwd: project })
  return project
})

describe("web: DSH's top bar over the thread", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'carries the workspace chip, empty for a thread in the project, and toggles the right panel',
      () =>
        Effect.gen(function* () {
          const project = yield* makeProject
          const { open, paths, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Hi.'] }]), { devArgs: ['--project', project] })
          const page = yield* open(desktop)
          yield* fill(page, '#message-draft', 'First')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Hi.')
          // A thread with no workspace of its own (it works in the project): workspace-jj's chip draws nothing.
          yield* seeAttached(page, '[data-wb-slot-item="workspace-jj.chip"] [data-workspace-chip="none"]')
          yield* paths.shoot(page, 'web-thread-ux/top-bar-desktop.png')

          // The bar's last control shows and hides the right panel; with nothing there yet it is disabled and says why.
          const toggle = page.locator('#right-panel-toggle')
          assert.strictEqual(yield* Effect.promise(() => toggle.getAttribute('aria-disabled')), 'true')
          assert.match((yield* Effect.promise(() => toggle.getAttribute('data-tip'))) ?? '', /drag a tab or a thread there/u)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process on a scratch jj repository, Chromium and one scripted turn.
      120_000,
    )
  })
})
