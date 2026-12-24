import { assert, describe, it } from '@effect/vitest'
import { chromium } from '@playwright/test'
import { notreCli, platform, seeText, servedBundle, setupLeft, startOwnedServe } from '@notrecode/web-testing'
import { Clock, Effect, FileSystem, Option, Path, Schedule } from 'effect'

/**
 * Owner 2026-12-24: the account card of an open page kept saying 2 % left after a server restart, while the stored
 * reading said 56 %. The page is never reloaded here: the reading changes while no server runs, so no change event
 * reaches the page, and the chip and its card must still say the new one once the next server answers.
 */

const running = (pid: number) => {
  try {
    globalThis.process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('web: an open page after a server restart', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws the account reading that changed while the server was away, without a reload',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-account-card-restart-' })
          const home = path.join(scratch, 'home')
          const project = path.join(scratch, 'project')
          for (const directory of [home, project]) yield* fs.makeDirectory(directory, { recursive: true })
          yield* fs.writeFileString(path.join(home, 'config.json'), `${JSON.stringify(setupLeft({}), null, 2)}\n`)
          const now = yield* Clock.currentTimeMillis
          // Inside one period a lower reading is an old one and is not stored, so the second belongs to the next period.
          const observed = (usedPercent: number, resetsAt: number) =>
            notreCli(home, [
              'ops',
              'run',
              'accounts.observeRateLimits',
              JSON.stringify({ account: 'claude-mine', windows: [{ id: 'five_hour', usedPercent, resetsAt, status: 'allowed' }] }),
            ])
          yield* notreCli(home, ['ops', 'run', 'accounts.add', JSON.stringify({ id: 'claude-mine', kind: 'claude', displayName: 'Claude Mine' })])
          yield* observed(98, now + 2 * 3_600_000)

          const bundle = path.join(yield* servedBundle, 'notre.mjs')
          // No provider CLI on this PATH: only the two readings below are ever stored.
          const env = { NOTRECODE_SHARED_SERVER: 'off', PATH: '/usr/bin:/bin' }
          const first = yield* startOwnedServe({ bundle, home, cwd: project, env })
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const page = yield* Effect.promise(() => browser.newPage({ viewport: { width: 1280, height: 800 } }))
          yield* Effect.promise(() => page.goto(first.url))
          const words = '[data-account-chip="claude-mine"] [data-part="account-words"]'
          yield* seeText(page, words, '2%')
          // Set on the page itself: a reload would lose it.
          yield* Effect.promise(() => page.locator('html').evaluate(element => element.setAttribute('data-same-page', 'yes')))

          yield* Effect.sync(() => globalThis.process.kill(first.pid, 'SIGTERM'))
          const stopped = yield* Effect.sync(() => running(first.pid)).pipe(
            Effect.repeat({ schedule: Schedule.spaced('100 millis'), while: alive => alive }),
            Effect.timeoutOption('30 seconds'),
          )
          assert.isTrue(Option.isSome(stopped), `the first serve (pid ${first.pid}) stopped`)
          yield* observed(44, now + 7 * 3_600_000)
          const second = yield* startOwnedServe({ bundle, home, cwd: project, env, port: Number(new URL(first.url).port) })
          assert.notStrictEqual(second.pid, first.pid, 'a new serve process')

          yield* seeText(page, words, '56%')
          yield* Effect.promise(() => page.locator('[data-account-chip="claude-mine"]').hover())
          yield* seeText(page, '[data-account-tip="claude-mine"]', '56% left')
          assert.strictEqual(yield* Effect.promise(() => page.locator('html').getAttribute('data-same-page')), 'yes', 'the page was never reloaded')
        }).pipe(Effect.scoped),
      // Builds the CLI bundle with the web UI (shared across the system run), boots two `notre serve` and a browser.
      300_000,
    )
  })
})
