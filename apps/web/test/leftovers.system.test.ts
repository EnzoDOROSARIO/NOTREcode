import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import {
  openSession,
  openSettings,
  platform,
  pressKey,
  seeAttached,
  seeCount,
  seeGone,
  seeText,
  seeVisible,
  settingsTab,
  type Viewport,
} from '@notrecode/web-testing'

/**
 * The Leftovers panel on the real app, opened from Settings › Leftovers as a person does: one expired artifact, its
 * Remove, the confirmation as the page's modal (what it does, what cannot be undone, the focus on Cancel) and the row
 * still there after Cancel and after Escape; screenshots under `apps/web/artifacts/` (desktop and phone) with
 * `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify([{ text: ['Nothing to run here.'] }])

/** Stores one artifact that expires in a second, so the artifacts owner lists it as a leftover once it has. */
const seedExpiredArtifact = (options: { readonly home: string; readonly project: string }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const cli = `${import.meta.dirname}/../../cli/src/main.ts`
    const [code, stdout] = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(
            globalThis.process.execPath,
            [cli, 'ops', 'run', 'artifacts.put', JSON.stringify({ text: 'expired export bytes\n', name: 'old-export.log', ttlSeconds: 1 })],
            {
              cwd: options.project,
              env: { HOME: options.home, NOTRECODE_HOME: options.home, NOTRECODE_PROJECT: options.project },
              extendEnv: false,
              stdin: 'ignore',
            },
          ),
        )
        return yield* Effect.all([handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString)], { concurrency: 'unbounded' })
      }),
    )
    if (Number(code) !== 0) return yield* Effect.die(new Error(`artifacts.put exited ${Number(code)}: ${stdout}`))
    // The artifact's own expiry (one second) is the grace period the owner reads: wait until it is past.
    // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- the expiry is judged by a separate server process's real clock; 1 s is the shortest ttl artifacts.put accepts
    yield* Effect.sleep('1200 millis')
  })

describe('web: the Leftovers panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens from Settings, lists an expired artifact, asks before removing it and keeps it on Cancel and on Escape; desktop and phone',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { paths, open, pageErrors, home } = yield* openSession(script)
          const project = path.join(home, '..', 'project')
          yield* fs.makeDirectory(project, { recursive: true })
          yield* seedExpiredArtifact({ home, project })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `leftovers-${viewport.name}-${name}.png`)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Leftovers')
            yield* Effect.promise(() => page.locator('[data-leftovers-action="open-panel"]').click())
            // The panel opens behind the Settings dialog, which stays (plans/17 SO1): a person closes it to reach the panel.
            yield* seeAttached(page, '[data-leftovers-opened]')
            yield* Effect.promise(() => page.getByRole('button', { name: 'Close settings', exact: true }).click())
            yield* seeGone(page, '[data-leftovers-settings]')
            const row = '[data-leftovers-panel] [data-leftover]'
            yield* seeVisible(page, row, 20_000)
            yield* seeText(page, row, 'old-export.log')
            yield* seeCount(page, row, 1)
            yield* shoot('01-panel')
            const dialog = '[role="alertdialog"] [data-receipt="remove"]'
            const ask = Effect.promise(() => page.locator(`${row} [data-row-action="remove"]`).first().click()).pipe(
              Effect.andThen(seeVisible(page, dialog, 15_000)),
            )
            yield* ask
            yield* seeText(page, dialog, 'Remove 1 copy?')
            yield* seeText(page, dialog, 'old-export.log')
            yield* seeText(page, dialog, 'Cannot be undone.')
            // A stray Enter keeps everything: the focus starts on Cancel.
            yield* seeAttached(page, `${dialog} [data-receipt-cancel]:focus`)
            yield* shoot('02-confirm')
            yield* Effect.promise(() => page.locator(`${dialog} [data-receipt-cancel]`).click())
            yield* seeGone(page, dialog)
            yield* ask
            yield* pressKey(page, 'Escape')
            yield* seeGone(page, dialog)
            yield* seeText(page, row, 'old-export.log')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, seeds an artifact through the CLI, then two viewports.
      90_000,
    )
  })
})
