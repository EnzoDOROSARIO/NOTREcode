import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { runCliIn, scratch } from './harness.ts'

describe('mao tui and cli.defaultInterface', () => {
  it.live('`mao tui` is a command with the TUI flags, and cli.defaultInterface is a validated setting', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

      const help = yield* mao('tui', '--help')
      assert.isTrue(help.success, help.output)
      for (const flag of ['--url', '--token-env', '--color', '--mouse']) assert.include(help.stdout, flag)

      const set = yield* mao('config', 'set', 'cli.defaultInterface', 'tui')
      assert.isTrue(set.success, set.output)
      const read = yield* mao('config', 'get', 'cli.defaultInterface', '--json')
      assert.include(read.stdout, '"tui"')
      const invalid = yield* mao('config', 'set', 'cli.defaultInterface', 'gui')
      assert.isFalse(invalid.success)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
