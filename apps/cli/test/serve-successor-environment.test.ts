import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { hotSinceVariable } from '@notrecode/runtime-contracts/serve-restart'
import { Effect } from 'effect'
import { takeHotSince } from '../src/serve-successor.ts'

/** The variable set to `value` for one test, and put back as it was. */
const withHotSince = (value: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = globalThis.process.env[hotSinceVariable]
      globalThis.process.env[hotSinceVariable] = value
      return before
    }),
    before =>
      Effect.sync(() => {
        if (before === undefined) delete globalThis.process.env[hotSinceVariable]
        else globalThis.process.env[hotSinceVariable] = before
      }),
  )

/**
 * A successor kept `NOTRECODE_HOT_SINCE` in its environment for life, so every agent it started inherited it, and a
 * scratch `notre serve --hot` an agent ran replayed saves from hours before. Planted fault: drop the `delete` in
 * `takeHotSince`, and the child process below still lists the variable.
 */
describe('serve successor: the time a --hot server handed over', () => {
  it.live('is read once and never inherited by what the successor starts', () =>
    Effect.gen(function* () {
      yield* withHotSince('1798050572168')
      assert.strictEqual(yield* takeHotSince, 1_798_050_572_168)
      const child = yield* captureProcess({ command: 'env', timeout: '10 seconds', maxBytes: 1 << 20 })
      assert.isFalse(
        child.stdout.split('\n').some(line => line.startsWith(`${hotSinceVariable}=`)),
        'a process the successor starts must not see when it took over',
      )
      assert.isUndefined(yield* takeHotSince, 'a second read has nothing left')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('that is not a time counts as none, and is taken out all the same', () =>
    Effect.gen(function* () {
      yield* withHotSince('soon')
      assert.isUndefined(yield* takeHotSince)
      assert.isUndefined(globalThis.process.env[hotSinceVariable])
    }).pipe(Effect.scoped),
  )
})
