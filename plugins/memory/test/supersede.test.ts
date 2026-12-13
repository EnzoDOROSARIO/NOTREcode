import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect } from 'effect'
import { type Note, memoryDigest, memoryList, memoryNote, memorySearch } from '../src/contracts.ts'
import { type MemoryOptions, memoryPlugin } from '../src/index.ts'
import { alice, database } from './harness.ts'

const writer: Invocation = alice('notrecode')

/**
 * One saved note that replaces another: the old one leaves the digest and the default search, stays listed, and the
 * search only returns it when the caller asks for superseded notes. Both retrieval paths answer the same way.
 */
const proveSupersede = (options: MemoryOptions) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([memoryPlugin(options)])
    const older: Note = yield* kernel.invoke(memoryNote, { scope: 'project', kind: 'project', text: 'deploys go through Fly' }).pipe(withInvocation(writer))
    const newer: Note = yield* kernel
      .invoke(memoryNote, {
        scope: 'project',
        kind: 'project',
        text: 'deploys go through the VPS now',
        replaces: [older.id],
      })
      .pipe(withInvocation(writer))

    assert.notProperty(newer, 'supersededBy', 'the new note replaced something; nothing replaced it')

    const digest = yield* kernel.invoke(memoryDigest, { project: 'notrecode', maxBytes: 8_000 })
    assert.include(digest.text, 'VPS', 'the correcting note is in the digest')
    assert.notInclude(digest.text, 'Fly', 'the note it corrects leaves the digest')

    const current = yield* kernel.invoke(memorySearch, { query: 'deploys' })
    assert.deepStrictEqual(
      current.map(hit => hit.note.id),
      [newer.id],
      'the default search no longer returns the note a newer one corrected',
    )

    const all = yield* kernel.invoke(memorySearch, { query: 'deploys', includeSuperseded: true })
    assert.deepStrictEqual(new Set(all.map(hit => hit.note.id)), new Set([older.id, newer.id]))
    assert.strictEqual(all.find(hit => hit.note.id === older.id)?.note.supersededBy, newer.id)

    const listed = yield* kernel.invoke(memoryList, {})
    assert.deepStrictEqual(new Set(listed.map(listed => listed.id)), new Set([older.id, newer.id]))
    assert.strictEqual(listed.find(listed => listed.id === older.id)?.supersededBy, newer.id, 'the replaced note says what replaced it')
    assert.notProperty(listed.find(listed => listed.id === newer.id) ?? {}, 'supersededBy')

    const missing = yield* Effect.flip(
      kernel
        .invoke(memoryNote, {
          scope: 'project',
          kind: 'project',
          text: 'deploys go through a host that does not exist',
          replaces: ['missing'],
        })
        .pipe(withInvocation(writer)),
    )
    assert.strictEqual(missing._tag, 'MemoryNoteNotFound', 'an unknown id is a typed, recoverable error')
    if (missing._tag === 'MemoryNoteNotFound') assert.strictEqual(missing.id, 'missing', 'the error names the id that was not there')
    assert.lengthOf(yield* kernel.invoke(memoryList, {}), 2, 'a note whose replacement failed is not stored')
    assert.notInclude((yield* kernel.invoke(memoryDigest, { project: 'notrecode', maxBytes: 8_000 })).text, 'does not exist')
  }).pipe(Effect.provide(database))

describe('memory.note replaces', () => {
  it.live('a replaced note leaves the digest and search but stays listed', () => proveSupersede({}))

  it.live('the LIKE fallback hides a replaced note too', () => proveSupersede({ search: 'like' }))
})
