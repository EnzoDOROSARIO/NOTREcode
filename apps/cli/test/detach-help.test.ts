import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { runCliIn, runMainIn, scratch, type Scratch } from './harness.ts'

/**
 * `--detach` submits the turn to the shared-server daemon, whose slot lives at `servers/<build>-<envKey>/server.json`
 * (QA 2026-12-01, CLI 2). Only `mao server restart` (or a `mao` in a project) publishes that slot: `mao serve` writes
 * `servers/served.json` for the web transport and nothing else. Both the root `--detach` description and the refusal
 * named `mao serve`, so a reader who took the advice started a web server, retried, and got the same sentence back with
 * no way forward.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

// The first in-process CLI boot in a worker loads the whole plugin graph through Vite (measured 4.3–8.5 s on a loaded
// machine); both cases here boot once and then parse or refuse, so the budget covers a cold worker.
const cold = 60_000

const mao = (dirs: Scratch, args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

describe('--detach names the command that starts a shared server', () => {
  live(
    'the refusal with no shared server points at `mao server restart`, not `mao serve`',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        // Through `runMain`, the path the binary takes: the refusal is rendered as `error:` plus `hint:`.
        const result = yield* runMainIn({ home: dirs.home, project: dirs.project, args: ['-p', 'detach-me', '--detach'] })
        assert.notStrictEqual(result.exitCode, 0, `--detach without a server must fail: ${result.output.slice(0, 800)}`)
        assert.include(result.stderr, 'mao server restart', `the refusal names the one next step: ${result.output.slice(0, 800)}`)
        // `mao serve` is the web transport: following that advice lands on the same refusal.
        assert.notInclude(result.output, '`mao serve`', `the refusal stopped sending the reader to the web transport: ${result.output.slice(0, 800)}`)
      }),
    cold,
  )

  live(
    'the root help flag line names `mao server restart` too',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const all = yield* mao(dirs, ['--help', '--all'])
        assert.isTrue(all.success, all.output)
        const line = all.stdout.split('\n').find(each => each.trim().startsWith('--detach')) ?? ''
        assert.include(line, 'mao server restart', `the --detach flag line names the starter: ${all.stdout.slice(0, 2000)}`)
        assert.notInclude(line, '`mao serve`', `the --detach flag line points at the web transport: ${all.stdout.slice(0, 2000)}`)
      }),
    cold,
  )
})
