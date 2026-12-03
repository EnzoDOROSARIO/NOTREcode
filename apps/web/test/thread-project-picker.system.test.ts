import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@maocode/kernel-test/child'
import { Effect, FileSystem } from 'effect'
import { fill, openSession, platform, seeText, type Viewport } from './dev-session.ts'

/**
 * DSH's project picker over the thread list: every project, or one chosen from a list the person can search; the choice
 * reads that project's threads (`threads.list { project }`) and stays in the address bar.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

describe('web: the thread list project picker', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'searches the projects, narrows the list to the one picked, and goes back to every project',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const alpha = yield* fs.makeTempDirectoryScoped({ prefix: 'alpha-' })
          const beta = yield* fs.makeTempDirectoryScoped({ prefix: 'beta-' })
          const { open, paths, pageErrors } = yield* openSession('[]')
          const page = yield* open(desktop)
          const server = (yield* Effect.promise(() => page.locator('meta[name="maocode-server"]').getAttribute('content'))) ?? ''
          const token = (yield* Effect.promise(() => page.locator('meta[name="maocode-token"]').getAttribute('content'))) ?? ''
          const create = (title: string, project: string) => invokeOperation({ server, token, operation: 'threads.create', input: { title, project } })
          yield* create('Alpha task', alpha)
          yield* create('Beta task', beta)
          yield* seeText(page, '#threads', 'Beta task')
          yield* seeText(page, '#threads', 'Alpha task')

          yield* Effect.promise(() => page.locator('#thread-project').click())
          yield* fill(page, '#thread-project-search', 'alpha')
          yield* paths.shoot(page, 'thread-list/project-picker-desktop.png')
          yield* Effect.promise(() => page.locator(`[data-project-option="${alpha}"]`).click())
          yield* seeText(page, '#thread-project', alpha.split('/').at(-1) ?? alpha)
          yield* Effect.promise(() => page.locator('#threads', { hasText: 'Beta task' }).waitFor({ state: 'detached', timeout: 10_000 }))
          yield* seeText(page, '#threads', 'Alpha task')
          assert.include(decodeURIComponent(page.url()), `project=${alpha}`, 'the choice is in the address bar')

          yield* Effect.promise(() => page.locator('#thread-project').click())
          yield* Effect.promise(() => page.locator('[data-project-option="all"]').click())
          yield* seeText(page, '#threads', 'Beta task')
          assert.notInclude(page.url(), 'project=')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium.
      60_000,
    )
  })
})
