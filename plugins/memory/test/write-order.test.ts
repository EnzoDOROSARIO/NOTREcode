import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { memoryArchive, memoryDigest, memoryList, memorySearch } from '../src/contracts.ts'
import { memoryPlugin } from '../src/index.ts'
import { addNote, alice, database } from './harness.ts'

/**
 * `it.effect` holds the clock still, so every note of a test carries the same millisecond, as notes written in one turn
 * can. Only the order they were written in may decide then: not their text, not their random id.
 */

const memory = makeKernel([memoryPlugin({ search: 'like' })])

/** Texts that match a query equally well and whose alphabetical order is neither the written order nor its reverse. */
const words = ['mango', 'apple', 'zebra', 'cedar', 'tiger', 'birch', 'whale', 'delta']

const writeAll = (kernel: KernelShape) => Effect.forEach(words, word => addNote(kernel, { scope: 'project', kind: 'project', text: `Deploys use ${word}.` }))

const newestFirst = (notes: ReadonlyArray<{ readonly id: string }>) => notes.map(note => note.id).toReversed()

describe('notes written in the same millisecond', () => {
  it.effect('memory.list answers the last written first, when the older text sorts after the newer one', () =>
    Effect.gen(function* () {
      const kernel = yield* memory
      const render = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Deploys use Render; the release bot pushes to it.' })
      const fly = yield* addNote(kernel, { scope: 'project', kind: 'feedback', text: 'Deploys use Fly now, not Render.' })
      assert.strictEqual(fly.createdAt, render.createdAt, 'the clock stands still')

      const listed = yield* kernel.invoke(memoryList, {})
      assert.deepStrictEqual(
        listed.map(note => note.id),
        [fly.id, render.id],
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('memory.list keeps the written order for notes archived together', () =>
    Effect.gen(function* () {
      const kernel = yield* memory
      const written = yield* writeAll(kernel)
      yield* kernel.invoke(memoryArchive, { ids: written.map(note => note.id) }).pipe(withInvocation(alice('notrecode')))

      const listed = yield* kernel.invoke(memoryList, { status: 'archived' })
      assert.deepStrictEqual(
        listed.map(note => note.id),
        newestFirst(written),
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('memory.search answers equally good hits the last written first', () =>
    Effect.gen(function* () {
      const kernel = yield* memory
      const written = yield* writeAll(kernel)

      const hits = yield* kernel.invoke(memorySearch, { query: 'deploys' })
      assert.deepStrictEqual(
        hits.map(hit => hit.note.id),
        newestFirst(written),
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('memory.search by full text answers equally good hits the last written first', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const written = yield* writeAll(kernel)

      const hits = yield* kernel.invoke(memorySearch, { query: 'deploys' })
      assert.deepStrictEqual(
        hits.map(hit => hit.note.id),
        newestFirst(written),
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('memory.digest names equally relevant notes the last written first', () =>
    Effect.gen(function* () {
      const kernel = yield* memory
      yield* writeAll(kernel)

      const digest = yield* kernel.invoke(memoryDigest, { project: 'notrecode', maxBytes: 8_000 })
      assert.deepStrictEqual(
        [...digest.text.matchAll(/Deploys use (\w+)\./gu)].map(match => match[1]),
        words.toReversed(),
      )
    }).pipe(Effect.provide(database)),
  )
})

describe('notes written minutes apart', () => {
  it.effect('memory.search by full text answers equally good hits the newest first, and a better hit before them', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const best = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Deploys, deploys, deploys.' })
      const written = yield* Effect.forEach(words, word =>
        Effect.andThen(TestClock.adjust('1 minute'), addNote(kernel, { scope: 'project', kind: 'project', text: `Deploys use ${word}.` })),
      )

      const hits = yield* kernel.invoke(memorySearch, { query: 'deploys' })
      assert.deepStrictEqual(
        hits.map(hit => hit.note.id),
        [best.id, ...newestFirst(written)],
      )
    }).pipe(Effect.provide(database)),
  )
})
