import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect } from 'effect'
import { memoryDigest, memoryForget, memoryList, memoryNote, memorySearch } from '../src/contracts.ts'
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
      const databaseNote = yield* addNote(kernel, { scope: 'team', kind: 'reference', text: 'Postgres is the primary database for notrecode.' })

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

      const bounded = yield* kernel.invoke(memoryDigest, { project: 'notrecode', maxBytes: 400 })
      assert.isAtMost(bounded.bytes, 400)
      assert.strictEqual(Utf8.byteLength(bounded.text), bounded.bytes)
      assert.isAtLeast(bounded.notes, 1)
      assert.isTrue(bounded.truncated, 'notes that do not fit are left out and reported')
      assert.include(bounded.text, 'Memory:')

      const whole = yield* kernel.invoke(memoryDigest, { project: 'notrecode', maxBytes: 8_000 })
      assert.strictEqual(whole.notes, 10)
      assert.isFalse(whole.truncated)

      assert.deepStrictEqual(yield* kernel.invoke(memoryDigest, { project: 'other-project' }), { text: '', bytes: 0, notes: 0, truncated: false })

      const personal = yield* addNote(kernel, { scope: 'personal', kind: 'user', text: 'Alice prefers short, evidence-first answers.' })
      const fromInvocation = yield* kernel.invoke(memoryDigest, {}).pipe(withInvocation(alice('notrecode')))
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

  it.live('a role note reaches the digest only when the digest names that role, and comes first', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const personal = yield* addNote(kernel, { scope: 'personal', kind: 'user', text: 'Alice prefers short, evidence-first answers.' })
      const project = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Postgres migrations live in db/migrate.' })
      const reviewer = yield* addNote(kernel, { scope: 'role:reviewer', kind: 'feedback', text: 'Reviewer lesson: rank findings by impact.' })
      const planner = yield* addNote(kernel, { scope: 'role:planner', kind: 'feedback', text: 'Planner lesson: rank findings by impact.' })

      const shared = yield* kernel.invoke(memoryDigest, { project: 'notrecode', maxBytes: 8_000 })
      assert.include(shared.text, personal.id)
      assert.include(shared.text, project.id)
      assert.notInclude(shared.text, reviewer.id, 'a foreign role note never rides in on the project clause')
      assert.notInclude(shared.text, planner.id)
      assert.notInclude(shared.text, 'role:reviewer')

      const forReviewer = yield* kernel.invoke(memoryDigest, { project: 'notrecode', role: 'reviewer', maxBytes: 8_000 })
      assert.include(forReviewer.text, reviewer.id)
      assert.notInclude(forReviewer.text, planner.id, 'another role’s note stays out')
      assert.include(forReviewer.text, 'File lessons about this role with scope role:reviewer.')
      const reviewerAt = forReviewer.text.indexOf(reviewer.id)
      const personalAt = forReviewer.text.indexOf(personal.id)
      assert.isTrue(reviewerAt < personalAt, 'the role’s own notes come first inside the same budget')
    }).pipe(Effect.provide(database)),
  )

  it.live('searching with a role keeps every note and ranks that role’s own first', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const reviewer = yield* addNote(kernel, { scope: 'role:reviewer', kind: 'feedback', text: 'Reviewer lesson: rank findings by impact.' })
      const planner = yield* addNote(kernel, { scope: 'role:planner', kind: 'feedback', text: 'Planner lesson: rank findings by impact.' })

      assert.deepStrictEqual(
        (yield* kernel.invoke(memorySearch, { query: 'rank findings impact' })).map(hit => hit.note.id).sort(),
        [planner.id, reviewer.id].sort(),
        'search without a role stays global',
      )
      assert.deepStrictEqual(
        (yield* kernel.invoke(memorySearch, { query: 'rank findings impact', role: 'reviewer' })).map(hit => hit.note.id),
        [reviewer.id, planner.id],
        'the named role ranks first, the other note stays searchable',
      )
      assert.deepStrictEqual(
        (yield* kernel.invoke(memoryList, { scope: 'role:planner' })).map(note => note.id),
        [planner.id],
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('a malformed role scope or role id fails to decode', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      for (const scope of ['role:', 'role:Bad']) {
        const refused = yield* Effect.flip(kernel.invokeEncoded(memoryNote.id, { scope, kind: 'feedback', text: 'A note with a malformed role scope.' }))
        assert.strictEqual(refused._tag, 'InvalidInput', `${scope} is not a role scope`)
      }
      const noSuchRole = yield* Effect.flip(kernel.invokeEncoded(memoryDigest.id, { role: 'none' }))
      assert.strictEqual(noSuchRole._tag, 'InvalidInput', 'none is a preset sentinel, not a role')
    }).pipe(Effect.provide(database)),
  )
})
