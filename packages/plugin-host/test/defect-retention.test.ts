import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit } from 'effect'
import { explode } from './fixtures.ts'
import { expectTag, platform, workspace } from './workspace.ts'

/** Calls that die: a defect is a bug, not a typed failure. */
const dieOnce = (call: Effect.Effect<unknown, unknown>) =>
  Effect.flatMap(Effect.exit(call), exit => (Exit.hasDies(exit) ? Effect.void : Effect.die(new Error(`expected a defect, got ${String(exit)}`))))

const bomberCounts = (counts: ReadonlyMap<string, number>) => [...counts].filter(([owner]) => owner.startsWith('bomber@'))

describe.concurrent('defect counts', () => {
  it.live('a reload drops the counters of the versions it stops serving, so a long-lived host keeps one per served plugin', () =>
    Effect.gen(function* () {
      const ws = yield* workspace
      yield* ws.write('installation', 'bomber.plugin.ts', { id: 'bomber', bomb: true })
      const { kernel, host } = yield* ws.boot()
      yield* expectTag(yield* host.reload, 'Reloaded')

      for (const edit of [{ born: true }, { born: false }, { born: true }]) {
        yield* dieOnce(kernel.invoke(explode, {}))
        assert.strictEqual(bomberCounts(yield* host.defects).length, 1, 'the version serving the generation is the only one counted')
        yield* ws.write('installation', 'bomber.plugin.ts', { id: 'bomber', bomb: true, ...edit })
        yield* expectTag(yield* host.reload, 'Reloaded')
      }
      assert.strictEqual(bomberCounts(yield* host.defects).length, 0, 'nothing is left of the versions the reload replaced')
    }).pipe(Effect.provide(platform)),
  )
})
