import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/**
 * A row the way Claude Code reports it: `input_tokens` is the uncached part, the cache reads are their own field, so a
 * prompt of 11 856 tokens arrives as 2 in and 11 854 cached. The scripted provider stores what a turn reports, which is
 * what makes this the shape to pin the printed rate against.
 */
const cachedScript = [{ text: ['ok'], usage: { inputTokens: 2, outputTokens: 5, cachedTokens: 11_854 } }]

describe('mao usage', () => {
  live(
    'prints the cache hit rate over the whole prompt: cache reads can never claim more than 100% of it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const file = dirs.file('turns.json')
        yield* dirs.writeFile(file, JSON.stringify(cachedScript))
        const turn = yield* runCliIn({
          home: dirs.home,
          project: dirs.project,
          args: ['-p', 'reply with the word ok', '--yes'],
          env: { MAOCODE_SCRIPTED_MODEL: file },
        })
        assert.isTrue(turn.success, turn.output)
        const usage = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['usage', '--by', 'thread'] })
        assert.isTrue(usage.success, usage.output)
        assert.match(usage.stdout, /\t2 in\t\d+ out\t11854 cached \(100% hit\)/u)
        assert.notInclude(usage.stdout, '592700%')
      }),
    60_000,
  )
})
