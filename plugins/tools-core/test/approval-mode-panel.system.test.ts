import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { openPanel, openSession, platform, seeVisible } from '@notrecode/web-plugin/testing'

/**
 * The Approval mode panel says what a change does not reach: a turn already running keeps the mode its CLI started with.
 * Read in Chromium on a desktop and at 390 px, where the sentence must wrap inside the page.
 *
 * Screenshots under `plugins/tools-core/artifacts/approval-mode/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const Created = Schema.Struct({ id: Schema.String })

describe('web: the Approval mode panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'says a running turn keeps its mode, readable at 1280 and 390',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const shots = path.join(import.meta.dirname, '..', 'artifacts', 'approval-mode')
          // The tools plugin, whose panel this is, loads only in a session that has a project; reading a mode is the owner's.
          const project = yield* fs.makeTempDirectoryScoped({ prefix: 'approval-mode-panel-' })
          const session = yield* openSession(JSON.stringify([]), { devArgs: ['--project', project], env: { NOTRECODE_WEB_OWNER: '1' } })
          const { id } = yield* Schema.decodeUnknownEffect(Created)(yield* session.invoke('threads.create', { title: 'Port the settings page' }))
          for (const viewport of [
            { name: 'desktop', width: 1280, height: 800 },
            { name: 'phone', width: 390, height: 844 },
          ]) {
            const page = yield* session.openAt(viewport, `/?view=thread&thread=${encodeURIComponent(id)}`)
            yield* openPanel({ page, kind: 'approval-mode', params: { threadId: id } })
            yield* seeVisible(page, '[data-approval-mode-scope]', 30_000)
            const note = page.locator('[data-approval-mode-scope]').first()
            assert.include(yield* Effect.promise(() => note.innerText()), 'a change reaches them from the next turn')
            const edge = (selector: string) =>
              Effect.promise(() =>
                page
                  .locator(selector)
                  .first()
                  .evaluate(element => getComputedStyle(element).borderTopColor),
              )
            assert.notStrictEqual(
              yield* edge('[data-approval-mode-choice][aria-pressed="true"]'),
              yield* edge('[data-approval-mode-choice][aria-pressed="false"]'),
              'the chosen mode looks chosen',
            )
            const box = yield* Effect.promise(() => note.boundingBox())
            assert.isNotNull(box)
            assert.isAtMost(box.x + box.width, viewport.width, `the sentence stays inside the page: ${JSON.stringify(box)}`)
            if (process.env.NOTRECODE_SCREENSHOTS === '1') {
              yield* fs.makeDirectory(shots, { recursive: true })
              yield* Effect.promise(() => page.screenshot({ path: path.join(shots, `${viewport.name}.png`) }))
            }
          }
          assert.deepStrictEqual(session.pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // One dev process and one Chromium, opened at two widths.
      90_000,
    )
  })
})
