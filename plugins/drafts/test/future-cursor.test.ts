import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { defaultMaxCachedDocuments, defaultMaxDrafts, makeDraftsPlugin, makeFollower, makeStore, maxDraftCharacters } from '../src/index.ts'
import { clientFrom, createDraft, database, push } from './harness.ts'

/** The bounds `makeDraftsPlugin` uses when the caller only cares about the log bound. */
const boundsWith = (maxLogUpdates: number) => ({
  maxCharacters: maxDraftCharacters,
  maxLogUpdates,
  maxDrafts: defaultMaxDrafts,
  maxUpdateBytes: 8 * 1024 * 1024,
  maxCachedDocuments: defaultMaxCachedDocuments,
})

describe('the log position a follower resumes from', () => {
  it.effect('a cursor past the head still delivers the next edit once', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const kernel = yield* makeKernel([makeDraftsPlugin({ maxLogUpdates: 64 })])
      const created = yield* createDraft(kernel, { text: 'v0' })
      const editor = clientFrom(created.state)

      // A caller that kept a position from a future generation, or a stale counter, asks for rows past the head.
      const follower = yield* makeFollower({ id: created.draft.id, after: 1_000, store: makeStore({ sql, bounds: boundsWith(64) }) })
      assert.strictEqual(follower.opened._tag, 'Snapshot')
      assert.strictEqual(follower.opened._tag === 'Snapshot' ? follower.opened.text : '', 'v0')

      editor.append('!')
      yield* push(kernel, created.draft.id, editor)

      // The snapshot was the whole state, so the edit after it is the only thing left to deliver.
      const caught = yield* follower.catchUp()
      assert.deepStrictEqual(
        caught.map(event => event._tag),
        ['Updated'],
      )
      const last = caught.at(-1)
      assert.strictEqual(last?._tag === 'Updated' ? last.text : '', 'v0!', 'the edit made after the follower opened still arrives')
      editor.close()
    }).pipe(Effect.provide(database)),
  )
})
