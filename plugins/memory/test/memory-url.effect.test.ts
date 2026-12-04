// @vitest-environment happy-dom
import { assert, afterEach, describe, it } from '@effect/vitest'
import { Story } from '@effect/ui/testing'
import { Effect } from 'effect'
import { LoadNotes, MemoryMessage, MemoryNoDeps, Search as SearchNotes } from '../src/ui/memory.ts'

/**
 * Settings › Memory owns its search in the address bar as `p.memory.q` (`PluginUrl`): a link, a reload and Back are
 * that search again.
 */

/** The page's search, as the address bar holds it after the view answered. */
const search = () => globalThis.location.search

afterEach(() => {
  globalThis.history.replaceState(null, '', '/')
})

describe('Settings › Memory writes its search to the URL', () => {
  it.effect('the memory search, and Back clearing its hits', () =>
    Effect.gen(function* () {
      const memory = yield* Story.make(MemoryNoDeps, {})
      memory.resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
      memory.send(MemoryMessage.TypedQuery({ value: 'release notes' }))
      assert.include(search(), 'p.memory.q=release+notes')

      // Back: the address bar names no search, and the list is shown again.
      globalThis.history.replaceState(null, '', '/')
      memory.send(MemoryMessage.SearchedByUrl({ value: '' }))
      assert.strictEqual(memory.model.query, '')
      assert.isNull(memory.model.hits)

      // A reload boots on the search the URL names: its answers load with the notes.
      globalThis.history.replaceState(null, '', '/?p.memory.q=release+notes')
      const reloaded = yield* Story.make(MemoryNoDeps, {})
      reloaded
        .resolve(LoadNotes, MemoryMessage.Loaded({ notes: [] }))
        .expectExact(SearchNotes.make({ query: 'release notes' }))
        .resolve(SearchNotes, MemoryMessage.Searched({ query: 'release notes', hits: [] }))
      assert.strictEqual(reloaded.model.query, 'release notes')
      assert.isFalse(reloaded.model.busy)
    }),
  )
})
