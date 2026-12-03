import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { openSession, platform, seeText, type Viewport } from './dev-session.ts'

/**
 * DSH's account chips in the status bar: each enabled account's initials, a bar for its fullest window, the percent and
 * the time to reset; a press opens the account cards, a full window reads as its limit.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const cliMain = `${import.meta.dirname}/../../cli/src/main.ts`

/** `mao` on the session's own home, as the CLI beside a running server: anything but exit 0 is the environment. */
const mao = (home: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(globalThis.process.execPath, [cliMain, ...args], {
            cwd: home,
            env: { HOME: home, MAOCODE_HOME: home },
            extendEnv: false,
            stdin: 'ignore',
          }),
        )
        const [code, output] = yield* Effect.all([handle.exitCode, handle.all.pipe(Stream.decodeText, Stream.mkString)], { concurrency: 'unbounded' })
        if (Number(code) !== 0) return yield* Effect.die(new Error(`mao ${args.join(' ')} exited ${code}: ${output}`))
        return output
      }),
    )
  })

describe('web: the account chips in the status bar', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws a chip per account with its fullest window and reset, and opens the account cards',
      () =>
        Effect.gen(function* () {
          const { open, home, paths, pageErrors } = yield* openSession('[]')
          const inTwoHours = Date.UTC(2100, 0, 1)
          yield* mao(home, ['ops', 'run', 'accounts.add', JSON.stringify({ id: 'claude-alex', kind: 'claude', displayName: 'Claude Alex' })])
          yield* mao(home, [
            'ops',
            'run',
            'accounts.observeRateLimits',
            JSON.stringify({
              account: 'claude-alex',
              windows: [
                { id: 'five_hour', usedPercent: 72, resetsAt: inTwoHours, status: 'allowed' },
                { id: 'seven_day', usedPercent: 30, resetsAt: inTwoHours, status: 'allowed' },
              ],
            }),
          ])
          const page = yield* open(desktop)
          yield* seeText(page, '[data-account-chip="claude-alex"]', 'CA')
          yield* seeText(page, '[data-account-chip="claude-alex"]', '72%')
          yield* paths.shoot(page, 'thread-list/account-chips-desktop.png')
          yield* Effect.promise(() => page.locator('[data-account-chip="claude-alex"]').click())
          yield* seeText(page, '[data-account-card="claude-alex"]', 'Claude Alex')
          assert.include(yield* Effect.promise(() => page.locator('[data-account-card="claude-alex"]').innerText()), '30%')
          yield* paths.shoot(page, 'thread-list/account-cards-desktop.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, two CLI runs and Chromium.
      90_000,
    )
  })
})
