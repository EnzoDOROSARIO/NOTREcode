import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { fill, openSession, openThreads, platform, press, seeText, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * The thread list row's second line names the model a thread's last turn ran (`[maker logo] <model>`, and the account
 * beside it when one is routed). One message is sent per viewport on the real app; the list is opened and its row is
 * shot. The scripted model has no account, so the account half is unverified here.
 *
 * Screenshots under `plugins/threads/artifacts/thread-row-model/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

describe('web: a thread list row names its model', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a row shows the model its last turn ran; the scripted model has no account, so no account is drawn',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = path.resolve(import.meta.dirname, '..')
          const script = JSON.stringify(
            viewports.map(viewport => ({
              match: `Name the model ${viewport.name}`,
              text: [`Answered on ${viewport.name}.`],
            })),
          )
          yield* fs.makeDirectory(path.join(project, 'artifacts', 'thread-row-model'), { recursive: true })
          const { open, paths, pageErrors } = yield* openSession(script, { devArgs: ['--project', project], artifacts: path.join(project, 'artifacts') })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* fill(page, '#message-draft', `Name the model ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '[data-wb-body]', `Answered on ${viewport.name}.`)
            yield* openThreads(page, viewport)
            yield* Effect.promise(() =>
              page
                .locator('#threads li[data-thread]', { hasText: `Name the model ${viewport.name}` })
                .locator('[data-part="row-model"]')
                .waitFor({ state: 'attached', timeout: 30_000 }),
            )
            yield* paths.shoot(page, `thread-row-model/${viewport.name}-01-rows.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: the dev server and Chromium boot once, then each viewport waits for its scripted answer and the list.
      240_000,
    )
  })
})
