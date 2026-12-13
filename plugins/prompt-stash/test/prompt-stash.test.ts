import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect, Layer, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { promptsList, promptsRemove, promptsSave, type SavedPrompt } from '../src/contracts.ts'
import { promptStashPlugin } from '../src/index.ts'
import { matchesPromptSearch } from '../src/search.ts'
import { database, databaseAt, withDatabaseFile } from './harness.ts'

const validUuid = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`

const only = (prompts: ReadonlyArray<SavedPrompt>): SavedPrompt => {
  const [first] = prompts
  if (first === undefined) throw new Error('expected one saved prompt')
  return first
}

const save = (kernel: KernelShape, input: { readonly text: string; readonly title?: string; readonly expectedRevision: string | null }) =>
  kernel.invoke(promptsSave, input)

describe('prompt library', () => {
  it.effect('saves prompts durably, newest edit first, with a monotone revision', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(5_000)
      const kernel = yield* makeKernel([promptStashPlugin()])

      const first = yield* save(kernel, { text: 'Review the diff.\nCheck edge cases.', expectedRevision: null })
      assert.strictEqual(first.kind, 'applied')
      assert.strictEqual(first.revision, 5_001)
      assert.deepStrictEqual(
        first.prompts.map(prompt => prompt.title),
        ['Review the diff.'],
      )
      const created = only(first.prompts)
      assert.strictEqual(created.updatedAt, 5_000)

      yield* TestClock.setTime(6_000)
      const second = yield* save(kernel, { title: 'Release notes', text: 'Summarize the changes.', expectedRevision: null })
      assert.strictEqual(second.revision, 6_000)
      assert.deepStrictEqual(
        second.prompts.map(prompt => prompt.title),
        ['Release notes', 'Review the diff.'],
      )
      assert.notStrictEqual(second.prompts[0]?.revision, second.prompts[1]?.revision)

      const listed = yield* kernel.invoke(promptsList, {})
      assert.deepStrictEqual(listed, { revision: 6_000, prompts: second.prompts })

      const edited = yield* kernel.invoke(promptsSave, {
        id: created.id,
        text: 'Review the diff before merging.',
        expectedRevision: created.revision,
      })
      assert.strictEqual(edited.kind, 'applied')
      assert.strictEqual(edited.revision, 6_001, 'a write in the same millisecond still advances the revision')
      const updated = only(edited.prompts.filter(prompt => prompt.id === created.id))
      assert.strictEqual(updated.text, 'Review the diff before merging.')
      assert.strictEqual(updated.title, 'Review the diff.', 'an update without a title keeps the stored one')
      assert.notStrictEqual(updated.revision, created.revision, 'every applied write mints a new prompt revision')
    }).pipe(Effect.provide(database)),
  )

  it.effect('refuses a stale write and keeps the stored prompt', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(5_000)
      const kernel = yield* makeKernel([promptStashPlugin()])
      const saved = yield* save(kernel, { text: 'Keep me', expectedRevision: null })
      const prompt = only(saved.prompts)

      const stale = yield* kernel.invoke(promptsSave, { id: prompt.id, text: 'Overwrite', expectedRevision: validUuid(1) })
      assert.strictEqual(stale.kind, 'conflict')
      assert.deepStrictEqual(stale.prompts, saved.prompts, 'a conflict changes nothing')

      const staleRemove = yield* kernel.invoke(promptsRemove, { id: prompt.id, expectedRevision: validUuid(1), confirm: true })
      assert.strictEqual(staleRemove.kind, 'conflict')
      assert.strictEqual((yield* kernel.invoke(promptsList, {})).prompts.length, 1)

      const unconfirmed = yield* Effect.flip(kernel.invokeEncoded(promptsRemove.id, { id: prompt.id, expectedRevision: prompt.revision }))
      assert.strictEqual(unconfirmed._tag, 'InvalidInput', 'removing needs the explicit confirm: true opt-in')
      const removed = yield* kernel.invoke(promptsRemove, { id: prompt.id, expectedRevision: prompt.revision, confirm: true })
      assert.strictEqual(removed.kind, 'applied')
      assert.deepStrictEqual(removed.prompts, [])
      assert.deepStrictEqual(yield* kernel.invoke(promptsList, {}), { revision: removed.revision, prompts: [] })
    }).pipe(Effect.provide(database)),
  )

  it.effect('stops at the prompt-count bound instead of dropping a stored prompt', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernel([promptStashPlugin({ maxPrompts: 2 })])
      yield* save(kernel, { text: 'First', expectedRevision: null })
      yield* TestClock.setTime(2_000)
      yield* save(kernel, { text: 'Second', expectedRevision: null })
      yield* TestClock.setTime(3_000)
      const over = yield* save(kernel, { text: 'Third', expectedRevision: null })
      assert.strictEqual(over.kind, 'limit')
      assert.deepStrictEqual(
        over.prompts.map(prompt => prompt.text),
        ['Second', 'First'],
      )
      assert.strictEqual(over.revision, 2_000, 'a refused write leaves the revision alone')
    }).pipe(Effect.provide(database)),
  )

  it.effect('stops at the character bound instead of writing a library past it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([promptStashPlugin({ maxLibraryCharacters: 1_500 })])
      const first = yield* save(kernel, { text: 'x'.repeat(1_200), expectedRevision: null })
      assert.strictEqual(first.kind, 'applied', 'the 100-character derived title and 1 200-character body fit')
      const second = yield* save(kernel, { text: 'y'.repeat(500), expectedRevision: null })
      assert.strictEqual(second.kind, 'limit')
      assert.strictEqual(second.prompts.length, 1)
    }).pipe(Effect.provide(database)),
  )

  it.effect('rejects a prompt that breaks its contract with a recovery hint', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([promptStashPlugin()])
      const tooLong = yield* Effect.flip(kernel.invoke(promptsSave, { title: 'x'.repeat(120), text: 'hi', expectedRevision: null }))
      assert.strictEqual(tooLong._tag, 'PromptInputInvalid')
      if (tooLong._tag !== 'PromptInputInvalid') throw new Error('expected the prompt contract to reject the title')
      assert.include(tooLong.hint, '100')

      const blank = yield* Effect.flip(kernel.invokeEncoded('prompts.save', { text: '', expectedRevision: null }))
      assert.strictEqual(blank._tag, 'InvalidInput')
      const missingId = yield* Effect.flip(kernel.invokeEncoded('prompts.save', { text: 'hi', expectedRevision: validUuid(1) }))
      assert.strictEqual(missingId._tag, 'InvalidInput')
    }).pipe(Effect.provide(database)),
  )

  it.effect('searches titles and bodies with the composer matcher and caps rows', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000)
      const kernel = yield* makeKernel([promptStashPlugin()])
      // Fixed ids keep the searched value stable: the matcher also reads the id, and a random one could hold the query.
      yield* kernel.invoke(promptsSave, {
        id: validUuid(11),
        title: 'Release notes',
        text: 'Summarize the changes since the last tag.',
        expectedRevision: null,
      })
      yield* TestClock.setTime(2_000)
      yield* kernel.invoke(promptsSave, {
        id: validUuid(12),
        title: 'Agent brief',
        text: `${'filler sentence '.repeat(100)}deployment-checklist`,
        expectedRevision: null,
      })
      yield* TestClock.setTime(3_000)
      yield* kernel.invoke(promptsSave, {
        id: validUuid(13),
        title: 'Diff review',
        text: 'Review the diff before merging.',
        expectedRevision: null,
      })

      assert.deepStrictEqual(
        (yield* kernel.invoke(promptsList, { search: 'DIFF' })).prompts.map(prompt => prompt.title),
        ['Diff review'],
      )
      assert.deepStrictEqual(
        (yield* kernel.invoke(promptsList, { search: 'rvdf' })).prompts.map(prompt => prompt.title),
        ['Diff review'],
      )
      assert.deepStrictEqual((yield* kernel.invoke(promptsList, { search: 'mergingdiff' })).prompts, [])
      assert.deepStrictEqual(
        (yield* kernel.invoke(promptsList, { search: 'deployment checklist' })).prompts.map(prompt => prompt.title),
        ['Agent brief'],
      )
      assert.deepStrictEqual((yield* kernel.invoke(promptsList, { search: '   ' })).prompts.length, 3)

      const limited = yield* kernel.invoke(promptsList, { limit: 1 })
      assert.deepStrictEqual(
        limited.prompts.map(prompt => prompt.title),
        ['Diff review'],
      )
      assert.strictEqual(limited.revision, 3_000)
    }).pipe(Effect.provide(database)),
  )

  it.effect('reloads the library and a revision no reader has seen drop below', () =>
    withDatabaseFile(filename =>
      Effect.gen(function* () {
        yield* TestClock.setTime(5_000)
        const first = yield* makeKernel([promptStashPlugin()]).pipe(Effect.provideContext(yield* Layer.build(databaseAt(filename))))
        const saved = yield* save(first, { text: 'Survives a restart', expectedRevision: null })

        // A wall clock that went backwards must not serve an older revision.
        yield* TestClock.setTime(4_000)
        const second = yield* makeKernel([promptStashPlugin()]).pipe(Effect.provideContext(yield* Layer.build(databaseAt(filename))))
        const listed = yield* second.invoke(promptsList, {})
        assert.deepStrictEqual(
          listed.prompts.map(prompt => prompt.title),
          ['Survives a restart'],
        )
        assert.strictEqual(listed.revision, saved.revision)

        const next = yield* save(second, { text: 'After the restart', expectedRevision: null })
        assert.strictEqual(next.revision, saved.revision + 1)
        assert.deepStrictEqual(next.prompts.map(prompt => prompt.text).sort(), ['After the restart', 'Survives a restart'])
      }),
    ),
  )

  it('keeps the composer matcher', () => {
    assert.isTrue(matchesPromptSearch({ value: 'id Release notes Summarize the changes', search: '' }))
    assert.isTrue(matchesPromptSearch({ value: 'x', search: '   ' }))
    assert.isTrue(matchesPromptSearch({ value: 'Agent brief ... deployment-checklist', search: 'deployment checklist' }))
    assert.isFalse(matchesPromptSearch({ value: 'Review the diff before merging.', search: 'mergingdiff' }))
  })

  it.effect('labels a prompt from its first line and breaks equally recent ties by id', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(5_000)
      const kernel = yield* makeKernel([promptStashPlugin()])
      const labelled = yield* save(kernel, { text: '  Review this patch\nCheck edge cases.', expectedRevision: null })
      assert.strictEqual(only(labelled.prompts).title, 'Review this patch')

      const longText = 'x'.repeat(120)
      const truncated = yield* save(kernel, { text: longText, expectedRevision: null })
      assert.strictEqual(only(truncated.prompts.filter(prompt => prompt.text === longText)).title, `${'x'.repeat(99)}…`)

      const blank = yield* save(kernel, { text: '  ', expectedRevision: null })
      assert.strictEqual(only(blank.prompts.filter(prompt => prompt.text === '  ')).title, 'Saved prompt')

      yield* TestClock.setTime(9_000)
      yield* kernel.invoke(promptsSave, { id: validUuid(22), text: 'Tie B', expectedRevision: null })
      yield* kernel.invoke(promptsSave, { id: validUuid(21), text: 'Tie A', expectedRevision: null })
      const listed = yield* kernel.invoke(promptsList, {})
      assert.deepStrictEqual(
        listed.prompts.slice(0, 2).map(prompt => prompt.id),
        [validUuid(21), validUuid(22)],
        'equally recent prompts keep a stable order',
      )
    }).pipe(Effect.provide(database)),
  )

  it('offers every operation as a JSON-Schema tool input', () => {
    for (const operation of [promptsList, promptsSave, promptsRemove]) {
      const document = Schema.toJsonSchemaDocument(operation.input)
      const raw = Object.keys(document.definitions).length === 0 ? document.schema : { ...document.schema, $defs: document.definitions }
      assert.doesNotThrow(() => Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(raw))
    }
  })
})
