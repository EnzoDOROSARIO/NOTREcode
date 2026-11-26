import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { runCliIn, scratch } from './harness.ts'

describe('mao tui and cli.defaultInterface', () => {
  it.live(
    '`mao tui` is a command with the TUI flags, and cli.defaultInterface is a validated setting',
    () =>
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
    // Five in-process `mao` commands, each reading and writing the installation config.
    10_000,
  )

  it.live(
    'tui.mouse is on by default, a validated boolean, and `--no-mouse` overrides it per run',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const help = yield* mao('tui', '--help')
        assert.include(help.stdout, '--no-mouse')
        const mouseDefault = yield* mao('config', 'get', 'tui.mouse', '--json')
        assert.include(mouseDefault.stdout, 'true')
        const mouseOff = yield* mao('config', 'set', 'tui.mouse', 'false')
        assert.isTrue(mouseOff.success, mouseOff.output)
        const mouseRead = yield* mao('config', 'get', 'tui.mouse', '--json')
        assert.include(mouseRead.stdout, 'false')
        const mouseInvalid = yield* mao('config', 'set', 'tui.mouse', 'sometimes')
        assert.isFalse(mouseInvalid.success)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Five in-process `mao` commands, each reading and writing the installation config.
    10_000,
  )
})
