import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { memoryArchive, memoryDigest, memorySearch } from '../src/contracts.ts'
import { memoryPlugin } from '../src/index.ts'
import { makeStore } from '../src/store.ts'
import { addNote, database } from './harness.ts'

const reader = () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient

    return makeStore({ sql, fullTextSearch: true, sha256: () => Effect.succeed('') })
  })

describe('note uses', () => {
  it.live('a digest that shows a note counts one use and stamps the date', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const note = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Deploys go through the blue gateway since the move.' })

      const digest = yield* kernel.invoke(memoryDigest, { project: 'notrecode', maxBytes: 8_000 })
      assert.include(digest.text, note.id, 'the digest shows the note')

      const store = yield* reader()
      const used = yield* store.usesOf(note.id)
      assert.strictEqual(used.uses, 1)
      assert.isNumber(used.lastUsedAt)
    }).pipe(Effect.provide(database)),
  )

  it.live('a search that returns a note gives it one more use each time', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const note = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Deploys go through the blue gateway since the move.' })

      const first = yield* kernel.invoke(memorySearch, { query: 'gateway' })
      assert.deepStrictEqual(
        first.map(hit => hit.note.id),
        [note.id],
        'the search returns the note',
      )
      const store = yield* reader()
      const once = yield* store.usesOf(note.id)
      assert.strictEqual(once.uses, 1)
      assert.isNumber(once.lastUsedAt)

      yield* kernel.invoke(memorySearch, { query: 'gateway' })
      const twice = yield* store.usesOf(note.id)
      assert.strictEqual(twice.uses, 2)
    }).pipe(Effect.provide(database)),
  )

  it.live('an archived note stays at zero uses with no date', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([memoryPlugin()])
      const note = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Deploys go through the blue gateway since the move.' })
      yield* kernel.invoke(memoryArchive, { ids: [note.id], reason: 'The gateway was retired.' })

      yield* kernel.invoke(memoryDigest, { project: 'notrecode', maxBytes: 8_000 })
      const hits = yield* kernel.invoke(memorySearch, { query: 'gateway', includeArchived: true })
      assert.deepStrictEqual(
        hits.map(hit => hit.note.id),
        [note.id],
        'the search still returns the archived note when asked',
      )

      const store = yield* reader()
      const used = yield* store.usesOf(note.id)
      assert.strictEqual(used.uses, 0, 'an archived note is never counted')
      assert.isNull(used.lastUsedAt, 'an archived note gets no use date')
    }).pipe(Effect.provide(database)),
  )
})
