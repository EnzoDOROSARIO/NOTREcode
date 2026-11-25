import { assert, describe, it } from '@effect/vitest'
import { makeKernel, withInvocation } from '@maocode/kernel'
import { Effect } from 'effect'
import { memoryDigest, memoryForget, memoryList, memorySearch } from '../src/contracts.ts'
import { memoryPlugin } from '../src/index.ts'
import { Utf8 } from '../src/utf8.ts'
import { addNote, alice, database } from './harness.ts'

describe('memory.note and memory.search', () => {
  it.live('stores notes and ranks the note that matches more query words first', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const migrations = yield* addNote(kernel, {
        scope: 'project',
        kind: 'project',
        text: 'Postgres migrations live in db/migrate; run pnpm db:migrate before tests.',
        tags: ['database'],
      })
      const plants = yield* addNote(kernel, { scope: 'personal', kind: 'user', text: 'Remember to water the plants.' })
      const databaseNote = yield* addNote(kernel, { scope: 'team', kind: 'reference', text: 'Postgres is the primary database for maocode.' })

      const hits = yield* kernel.invoke(memorySearch, { query: 'postgres migrations' })
      assert.deepStrictEqual(
        hits.map(hit => hit.note.id),
        [migrations.id, databaseNote.id],
        'the note matching both words outranks the one matching a single word',
      )
      assert.notInclude(
        hits.map(hit => hit.note.id),
        plants.id,
      )
      assert.isTrue(hits[0] !== undefined && hits[1] !== undefined && hits[0].score > hits[1].score)

      assert.deepStrictEqual(
        (yield* kernel.invoke(memorySearch, { query: 'postgres', scope: 'personal' })).map(hit => hit.note.id),
        [],
        'a scope filter narrows to notes filed under that scope',
      )
      assert.deepStrictEqual(
        (yield* kernel.invoke(memorySearch, { query: 'postgres', limit: 1 })).map(hit => hit.note.id),
        [migrations.id],
      )
      assert.deepStrictEqual(yield* kernel.invoke(memorySearch, { query: 'the and of' }), [], 'a stop-word-only query matches nothing')
      assert.deepStrictEqual(
        (yield* kernel.invoke(memoryList, { scope: 'project' })).map(note => note.id),
        [migrations.id],
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('the LIKE fallback finds and ranks notes when FTS5 is not used', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin({ search: 'like' })])
      const first = yield* addNote(kernel, {
        scope: 'project',
        kind: 'project',
        text: 'Postgres migrations live in db/migrate; run pnpm db:migrate before tests.',
      })
      const second = yield* addNote(kernel, { scope: 'team', kind: 'reference', text: 'Postgres is the primary database.' })
      const tagged = yield* addNote(kernel, {
        scope: 'personal',
        kind: 'reference',
        text: 'Deployment checklist for the frontend.',
        tags: ['kubernetes'],
      })

      const hits = yield* kernel.invoke(memorySearch, { query: 'postgres migrations' })
      assert.deepStrictEqual(
        hits.map(hit => hit.note.id),
        [first.id, second.id],
      )
      assert.deepStrictEqual(
        (yield* kernel.invoke(memorySearch, { query: 'kubernetes' })).map(hit => hit.note.id),
        [tagged.id],
        'tags are searchable even when the text does not contain the word',
      )
    }).pipe(Effect.provide(database)),
  )
})

describe('memory.note redaction', () => {
  it.live('a fake API key and a password assignment are redacted before storage and on every read', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const secret = 'sk-proj-abcdefghijklmnopqrstuvwx'
      const note = yield* addNote(kernel, {
        scope: 'project',
        kind: 'reference',
        text: `Use the staging key ${secret} for deploys; password = "hunter22hunter"`,
        tags: ['staging'],
      })

      assert.notInclude(note.text, secret)
      assert.notInclude(note.text, 'hunter22hunter')
      assert.include(note.text, '[REDACTED:api-key]')
      assert.include(note.text, 'password = "[REDACTED:secret]"')
      assert.isAtLeast(note.redactions, 2)

      const [hit] = yield* kernel.invoke(memorySearch, { query: 'staging' })
      assert.strictEqual(hit?.note.text, note.text)
      const [listed] = yield* kernel.invoke(memoryList, {})
      assert.strictEqual(listed?.text, note.text)
    }).pipe(Effect.provide(database)),
  )
})

describe('memory.forget', () => {
  it.live('changes nothing without confirm and removes the note with it', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const note = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Ephemeral decision: drop the legacy queue.' })

      const refused = yield* Effect.flip(kernel.invokeEncoded(memoryForget.id, { id: note.id, confirm: false }))
      assert.strictEqual(refused._tag, 'InvalidInput', 'forgetting needs the explicit confirm: true opt-in')
      assert.deepStrictEqual(
        (yield* kernel.invoke(memoryList, {})).map(listed => listed.id),
        [note.id],
        'a refused forget leaves the note in place',
      )

      assert.deepStrictEqual(yield* kernel.invoke(memoryForget, { id: note.id, confirm: true }), { id: note.id, forgotten: true })
      assert.deepStrictEqual(yield* kernel.invoke(memoryList, {}), [])
      assert.deepStrictEqual(yield* kernel.invoke(memorySearch, { query: 'legacy' }), [])
      const missing = yield* Effect.flip(kernel.invoke(memoryForget, { id: note.id, confirm: true }))
      assert.strictEqual(missing._tag, 'MemoryNoteNotFound')
    }).pipe(Effect.provide(database)),
  )
})

describe('memory.digest', () => {
  it.live('renders a bounded, prompt-ready digest of the notes in scope', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const longText = 'Deploy notes: the staging cluster runs behind the shared gateway; roll back by redeploying the previous tag.'
      yield* Effect.forEach(
        Array.from({ length: 10 }, (_, index) => index),
        index => addNote(kernel, { scope: 'project', kind: index % 2 === 0 ? 'project' : 'reference', text: `${longText} (${index})` }),
      )

      const bounded = yield* kernel.invoke(memoryDigest, { project: 'maocode', maxBytes: 400 })
      assert.isAtMost(bounded.bytes, 400)
      assert.strictEqual(Utf8.byteLength(bounded.text), bounded.bytes)
      assert.isAtLeast(bounded.notes, 1)
      assert.isTrue(bounded.truncated, 'notes that do not fit are left out and reported')
      assert.include(bounded.text, 'Memory:')

      const whole = yield* kernel.invoke(memoryDigest, { project: 'maocode', maxBytes: 8_000 })
      assert.strictEqual(whole.notes, 10)
      assert.isFalse(whole.truncated)

      assert.deepStrictEqual(yield* kernel.invoke(memoryDigest, { project: 'other-project' }), { text: '', bytes: 0, notes: 0, truncated: false })

      const personal = yield* addNote(kernel, { scope: 'personal', kind: 'user', text: 'Alice prefers short, evidence-first answers.' })
      const fromInvocation = yield* kernel.invoke(memoryDigest, {}).pipe(withInvocation(alice('maocode')))
      assert.include(fromInvocation.text, personal.id, 'the invocation scope supplies the project when the input omits it')

      const threadNote = yield* addNote(
        kernel,
        { scope: 'project', kind: 'feedback', text: 'Thread-only decision: keep the legacy queue.' },
        alice('other-project', 'thread-9'),
      )
      const forThread = yield* kernel.invoke(memoryDigest, { thread: 'thread-9' })
      assert.include(forThread.text, threadNote.id, 'a digest for a thread includes notes filed from it, whatever their project')
    }).pipe(Effect.provide(database)),
  )
})
