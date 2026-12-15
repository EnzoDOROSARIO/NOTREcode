import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect, Layer } from 'effect'
import { TestClock } from 'effect/testing'
import { promptsList, promptsSave, type SavedPrompt } from '../src/contracts.ts'
import { promptStashPlugin, type PromptStashOptions } from '../src/index.ts'
import { databaseAt, withDatabaseFile } from './harness.ts'

const validUuid = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`

const only = (prompts: ReadonlyArray<SavedPrompt>): SavedPrompt => {
  const [first] = prompts
  if (first === undefined) throw new Error('expected one saved prompt')
  return first
}

/**
 * One kernel with its own SQLite connection to `filename`. Two of them are two processes on one library: nothing is
 * shared but the file, which is exactly the case a per-process snapshot gets wrong.
 */
const kernelOn = (filename: string, options: PromptStashOptions = {}) =>
  Effect.gen(function* () {
    const connection = yield* Layer.build(databaseAt(filename))
    return yield* makeKernel([promptStashPlugin(options)]).pipe(Effect.provideContext(connection))
  })

const save = (kernel: KernelShape, input: { readonly id?: string; readonly text: string; readonly expectedRevision: string | null }) =>
  kernel.invoke(promptsSave, input)

/**
 * The two writers below are issued one after the other on purpose: `node:sqlite` is synchronous and the driver waits for
 * a busy write lock by blocking the event loop, so two genuinely simultaneous transactions on one file stall instead of
 * deciding. What these tests pin is that the second decision is made inside a transaction against the committed rows,
 * never against the snapshot its own connection read before.
 */
describe('prompt library across connections', () => {
  it.effect('shows a prompt another live kernel saved', () =>
    withDatabaseFile(filename =>
      Effect.gen(function* () {
        yield* TestClock.setTime(5_000)
        const first = yield* kernelOn(filename)
        const second = yield* kernelOn(filename)

        const saved = yield* save(first, { text: 'Saved through the first connection', expectedRevision: null })
        assert.strictEqual(saved.kind, 'applied')

        const listed = yield* second.invoke(promptsList, {})
        assert.deepStrictEqual(
          listed.prompts.map(prompt => prompt.text),
          ['Saved through the first connection'],
          'a library opened before the write must read the stored row, not an empty snapshot of its own',
        )
        assert.strictEqual(listed.revision, saved.revision)
        assert.deepStrictEqual(only(listed.prompts).revision, only(saved.prompts).revision)
      }),
    ),
  )

  it.effect('applies one of two edits made from the same revision and hands the loser the winner', () =>
    withDatabaseFile(filename =>
      Effect.gen(function* () {
        yield* TestClock.setTime(5_000)
        const first = yield* kernelOn(filename)
        const second = yield* kernelOn(filename)

        const created = yield* save(first, { id: validUuid(1), text: 'Draft one', expectedRevision: null })
        assert.strictEqual(created.kind, 'applied')
        const prompt = only(created.prompts)

        const seenFirst = yield* first.invoke(promptsList, {})
        const seenSecond = yield* second.invoke(promptsList, {})
        assert.deepStrictEqual(seenSecond, seenFirst, 'both writers must start from the same stored snapshot')

        const winner = yield* save(first, { id: prompt.id, text: 'Written by the first connection', expectedRevision: prompt.revision })
        const loser = yield* save(second, { id: prompt.id, text: 'Written by the second connection', expectedRevision: prompt.revision })

        assert.strictEqual(winner.kind, 'applied')
        assert.strictEqual(loser.kind, 'conflict', 'the stored revision moved, so the second edit must not apply')
        assert.deepStrictEqual(loser.prompts, winner.prompts, 'a conflict carries the library the winner wrote')
        assert.strictEqual(loser.revision, winner.revision)
        assert.strictEqual(only(loser.prompts.filter(saved => saved.id === prompt.id)).text, 'Written by the first connection')

        const reopened = yield* kernelOn(filename)
        const listed = yield* reopened.invoke(promptsList, {})
        assert.strictEqual(listed.revision, winner.revision)
        assert.strictEqual(only(listed.prompts).text, 'Written by the first connection', 'the winner is what the file holds')
      }),
    ),
  )

  it.effect('lets one of two writes that race on one connection apply', () =>
    withDatabaseFile(filename =>
      Effect.gen(function* () {
        yield* TestClock.setTime(5_000)
        const kernel = yield* kernelOn(filename)

        const created = yield* save(kernel, { id: validUuid(6), text: 'Draft one', expectedRevision: null })
        const prompt = only(created.prompts)

        const [left, right] = yield* Effect.all(
          [
            save(kernel, { id: prompt.id, text: 'Written from the left', expectedRevision: prompt.revision }),
            save(kernel, { id: prompt.id, text: 'Written from the right', expectedRevision: prompt.revision }),
          ],
          { concurrency: 'unbounded' },
        )
        const [applied] = [left, right].filter(mutation => mutation.kind === 'applied')
        const [conflicted] = [left, right].filter(mutation => mutation.kind === 'conflict')
        if (applied === undefined || conflicted === undefined) throw new Error(`expected one applied and one conflict, got ${left.kind} and ${right.kind}`)

        assert.deepStrictEqual(conflicted.prompts, applied.prompts, 'the loser reports what the winner committed')
        assert.deepStrictEqual((yield* kernel.invoke(promptsList, {})).prompts, applied.prompts, 'the transaction, not a mutex, serialized them')
      }),
    ),
  )

  it.effect('stops a second creator at the prompt bound the transaction reads', () =>
    withDatabaseFile(filename =>
      Effect.gen(function* () {
        yield* TestClock.setTime(5_000)
        const first = yield* kernelOn(filename, { maxPrompts: 1 })
        const second = yield* kernelOn(filename, { maxPrompts: 1 })

        const seenFirst = yield* first.invoke(promptsList, {})
        const seenSecond = yield* second.invoke(promptsList, {})
        assert.deepStrictEqual(seenSecond, seenFirst, 'both creators start from an empty library')

        const applied = yield* save(first, { id: validUuid(2), text: 'The one prompt', expectedRevision: null })
        assert.strictEqual(applied.kind, 'applied')

        const refused = yield* save(second, { id: validUuid(3), text: 'The second prompt', expectedRevision: null })
        assert.strictEqual(refused.kind, 'limit', 'the stored count already reached the bound')
        assert.deepStrictEqual(refused.prompts, applied.prompts, 'a refused write changes nothing')
      }),
    ),
  )

  it.effect('keeps the durable winner and a revision that only rises across connections', () =>
    withDatabaseFile(filename =>
      Effect.gen(function* () {
        yield* TestClock.setTime(5_000)
        const first = yield* kernelOn(filename)
        const second = yield* kernelOn(filename)

        const opening = yield* save(first, { id: validUuid(4), text: 'Older prompt', expectedRevision: null })
        assert.strictEqual(opening.kind, 'applied')

        yield* TestClock.setTime(6_000)
        const later = yield* save(second, { id: validUuid(5), text: 'Newer prompt', expectedRevision: null })
        assert.strictEqual(later.kind, 'applied')
        assert.isAbove(later.revision, opening.revision, 'the second connection continues the stored revision')

        const reopened = yield* kernelOn(filename)
        const listed = yield* reopened.invoke(promptsList, {})
        assert.strictEqual(listed.revision, later.revision)
        assert.deepStrictEqual(
          listed.prompts.map(prompt => prompt.text),
          ['Newer prompt', 'Older prompt'],
          'a reopened connection reads both rows, newest edit first',
        )
      }),
    ),
  )
})
