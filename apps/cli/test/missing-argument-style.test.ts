import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { runCliIn, scratch, type Scratch } from './harness.ts'

/**
 * QA 2026-11-28, 17: three commands answered the same mistake in three shapes. `mao threads show` (a hand-written command,
 * parsed by the CLI) said `Missing required argument: thread`, `mao threads archive` (generated from the operation) said
 * `mao threads archive needs <thread>`, and `mao plugins remove tracing --yes` said `tracing is not an installed plugin`
 * above a hint about built-ins.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 30_000)

const mao = (dirs: Scratch, args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

describe('one mistake, one shape', () => {
  live('a hand-written command and a generated one report a missing argument alike', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const shown = yield* mao(dirs, ['threads', 'show'])
      const archived = yield* mao(dirs, ['threads', 'archive'])
      assert.isFalse(shown.success, shown.output)
      assert.isFalse(archived.success, archived.output)
      assert.strictEqual(shown.failure?.message, 'mao threads show needs <thread>')
      assert.strictEqual(archived.failure?.message, 'mao threads archive needs <thread>')
      assert.strictEqual(shown.failure?.code, archived.failure?.code, 'both are a missing required argument')
      assert.strictEqual(shown.exitCode, archived.exitCode)
    }),
  )

  live('a built-in that cannot be removed says so, instead of "not an installed plugin" plus a hint about built-ins', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const removed = yield* mao(dirs, ['plugins', 'remove', 'tracing', '--yes'])
      assert.isFalse(removed.success, removed.output)
      assert.include(removed.failure?.message ?? '', 'tracing is a built-in plugin, so it cannot be removed')
      assert.notInclude(removed.failure?.message ?? '', 'is not an installed plugin')
      assert.include(removed.failure?.hint ?? '', 'mao plugins disable tracing')
    }),
  )
})
