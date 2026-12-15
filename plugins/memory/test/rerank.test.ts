import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Ref, Schema } from 'effect'
import { memorySearch } from '../src/contracts.ts'
import { memoryPlugin } from '../src/index.ts'
import { addNote, alice, database } from './harness.ts'

/**
 * A rules judge standing in for `decide.ask`: no model, one deterministic rule over the evidence it is handed. It is a
 * real implementation of the seam, loaded instead of `@notrecode/decide`, which is why this plugin reaches the judge by
 * operation id and depends on no decide package.
 */
const RulesAsk = defineOperation({
  id: 'decide.ask',
  kind: 'mutation',
  description: 'A rules judge: passes when the evidence names redis.',
  input: Schema.Struct({
    question: Schema.String,
    criteria: Schema.String,
    evidence: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    /** A `decide.ask` answer is `pass` or `fail`; this judge can also say nothing, which the rerank reads as abstain. */
    verdict: Schema.String,
    reason: Schema.String,
    decidedBy: Schema.String,
    model: Schema.NullOr(Schema.String),
    costMicros: Schema.Int,
  }),
})

/** Counts every call in `calls`, so a test can prove the judge was never asked. `abstains` answers outside the seam. */
const rulesJudge = (options: { readonly calls: Ref.Ref<number>; readonly abstains?: boolean }) =>
  definePlugin({
    id: 'memory-test-rules-judge',
    version: '0.0.0',
    operations: [RulesAsk],
    setup: Effect.succeed([
      contribute(RulesAsk).impl({
        name: 'rules',
        strength: 'default',
        run: input => {
          const relevant = (input.evidence ?? '').toLowerCase().includes('redis')
          return Ref.update(options.calls, count => count + 1).pipe(
            Effect.as({
              verdict: options.abstains === true ? 'abstain' : relevant ? 'pass' : 'fail',
              reason: relevant ? 'the note is about redis, the query’s subject' : 'the note never mentions redis',
              decidedBy: 'memory-test/rules-judge',
              model: null,
              costMicros: 0,
            }),
          )
        },
      }),
    ]),
  })

const judgeCalls = (calls: Ref.Ref<number>) => Ref.get(calls)

const search = (kernel: KernelShape, query: string, as: Invocation = alice('notrecode')) => kernel.invoke(memorySearch, { query }).pipe(withInvocation(as))

const searchAll = (kernel: KernelShape, query: string, limit: number) => kernel.invoke(memorySearch, { query, limit }).pipe(withInvocation(alice('notrecode')))

/**
 * Two notes where the retrieval order is wrong for the query’s subject: the notes on postgres match the word three
 * times and outrank the redis note, though redis is what the caller asked about. The LIKE backend's coverage ×
 * frequency score makes that order deterministic, whatever FTS5 would do with the same rows.
 */
const storeTwoNotes = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const postgres = yield* addNote(kernel, {
      scope: 'project',
      kind: 'project',
      text: 'Postgres postgres postgres: the queue tables are postgres, and migrations are in db/migrate.',
    })
    const redis = yield* addNote(kernel, {
      scope: 'team',
      kind: 'reference',
      text: 'Redis holds the session cache, with a ten minute TTL.',
    })

    return { postgres, redis }
  })

describe('memory.rerank', () => {
  it.live('off keeps the retrieval order and asks the judge nothing', () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0)
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like' }), rulesJudge({ calls })])
      const { postgres, redis } = yield* storeTwoNotes(kernel)

      const hits = yield* search(kernel, 'redis postgres')
      assert.deepStrictEqual(
        hits.map(hit => hit.note.id),
        [postgres.id, redis.id],
        'off is the plain score order: the note matching the word more often comes first',
      )
      assert.strictEqual(yield* judgeCalls(calls), 0, 'off calls no judge at all')
    }).pipe(Effect.provide(database)),
  )

  it.live('decide reorders the hits by the judge’s verdict and never drops one', () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0)
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like', rerank: 'decide' }), rulesJudge({ calls })])
      const { postgres, redis } = yield* storeTwoNotes(kernel)

      const hits = yield* search(kernel, 'redis postgres')
      assert.deepStrictEqual(
        hits.map(hit => hit.note.id),
        [redis.id, postgres.id],
        'the note the judge passed for the query moves above the one it failed',
      )
      assert.deepStrictEqual(hits.map(hit => hit.note.id).sort(), [postgres.id, redis.id].sort(), 'reordering never drops a hit')
      assert.isBelow(hits[0]?.score ?? 0, hits[1]?.score ?? 0, 'the hit that moved up carries its own, lower retrieval score: only the order changed')
      assert.strictEqual(yield* judgeCalls(calls), 2, 'one question per hit, inside the per-search budget')
    }).pipe(Effect.provide(database)),
  )

  it.live('an abstaining judge leaves the retrieval order exactly as it was', () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0)
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like', rerank: 'decide' }), rulesJudge({ calls, abstains: true })])
      const { postgres, redis } = yield* storeTwoNotes(kernel)

      const hits = yield* search(kernel, 'redis postgres')
      assert.deepStrictEqual(
        hits.map(hit => hit.note.id),
        [postgres.id, redis.id],
        'abstain keeps the score order',
      )
      assert.strictEqual(hits.length, 2)
    }).pipe(Effect.provide(database)),
  )

  it.live('without a decide.ask implementation search is unchanged and asks nothing', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like', rerank: 'decide' })])
      const { postgres, redis } = yield* storeTwoNotes(kernel)

      const hits = yield* search(kernel, 'redis postgres')
      assert.deepStrictEqual(
        hits.map(hit => hit.note.id),
        [postgres.id, redis.id],
        'a missing judge keeps the score order',
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('asks at most ten questions per search and keeps every hit beyond that', () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make(0)
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like', rerank: 'decide' }), rulesJudge({ calls })])
      const notes = yield* Effect.forEach(
        Array.from({ length: 12 }, (_, index) => index),
        index => addNote(kernel, { scope: 'project', kind: 'project', text: `Redis note ${index}: the cache is redis with a TTL.` }),
      )

      const hits = yield* searchAll(kernel, 'redis', 12)
      assert.deepStrictEqual(
        hits.map(hit => hit.note.id).sort(),
        notes.map(note => note.id).sort(),
        'hits past the rerank budget keep their place instead of disappearing',
      )
      assert.strictEqual(yield* judgeCalls(calls), 10, 'the per-search budget bounds the judge to the top ten hits')
    }).pipe(Effect.provide(database)),
  )
})
