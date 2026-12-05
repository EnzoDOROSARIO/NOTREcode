import { describe, it } from '@effect/vitest'
import { Story } from '@effect/ui/testing'
import { assert } from '@effect/vitest'
import { Effect } from 'effect'
import { LoadNotes, MemoryMessage, MemoryNoDeps, memoryUrl, Search as SearchNotes } from '../src/ui/memory.ts'

/**
 * Settings › Memory owns its search in the address bar as `p.memory.q` (`PanelUrl`): a link, a reload and Back are
 * that search again.
 */

describe('Settings › Memory keeps its search in the URL', () => {
  it.effect('the memory search, and Back clearing its hits', () =>
    Effect.gen(function* () {
      const memory = yield* Story.make(MemoryNoDeps, {})
      memory.resolve(memoryUrl.reading, memoryUrl.defaults).resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
      memory
        .send(MemoryMessage.TypedQuery({ value: 'release notes' }))
        .expectExact(memoryUrl.save({ q: 'release notes' }))
        .resolve(memoryUrl.writing, undefined)

      // Back: the address bar names no search, and the list is shown again.
      memory.send(MemoryMessage.SearchedByUrl({ value: '' }))
      assert.strictEqual(memory.model.query, '')
      assert.isNull(memory.model.hits)

      // A reload boots on the search the URL names: its answers load with the notes.
      const reloaded = yield* Story.make(MemoryNoDeps, {})
      reloaded
        .resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
        .resolve(memoryUrl.reading, { q: 'release notes' })
        .expectExact(SearchNotes.make({ query: 'release notes' }))
        .resolve(SearchNotes, MemoryMessage.Searched({ query: 'release notes', hits: [] }))
      assert.strictEqual(reloaded.model.query, 'release notes')
      assert.isFalse(reloaded.model.busy)
    }),
  )
})
