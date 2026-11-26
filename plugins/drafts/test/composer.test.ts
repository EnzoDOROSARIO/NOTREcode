import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { draftsGet, draftsList } from '../src/contracts.ts'
import { draftsPlugin, makeDraftsPlugin } from '../src/index.ts'
import { alice, clientFrom, createDraft, database, databaseAt, getDraft, openComposer, push, withDatabaseFile } from './harness.ts'

/** The composer rows one thread holds, read from SQLite rather than from an operation. */
const composerRows = (thread: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM draft_documents WHERE thread = ${thread} AND purpose = 'composer'`
  })

describe('the shared composer draft', () => {
  it.effect('opens one draft per thread, creating it on the first call and returning it on every later one', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([draftsPlugin])
      const first = yield* openComposer(kernel, 'thread-1')
      const second = yield* openComposer(kernel, 'thread-1')

      assert.strictEqual(first.draft.id, second.draft.id, 'opening twice returns the same draft')
      assert.strictEqual(first.draft.thread, 'thread-1')
      assert.strictEqual(first.text, '', 'a new composer draft is empty')
      assert.strictEqual(first.seq, 0)

      // The state is a real Yjs document: an editor opens it and types into it.
      const editor = clientFrom(first.state)
      editor.append('hello')
      yield* push(kernel, first.draft.id, editor)
      editor.close()
      assert.strictEqual((yield* getDraft(kernel, first.draft.id)).text, 'hello', 'edits go through the ordinary draft log')

      const other = yield* openComposer(kernel, 'thread-2')
      assert.notStrictEqual(other.draft.id, first.draft.id, 'another thread gets its own composer draft')

      // A composer draft is not a named draft: lists leave it out, including a thread-filtered list.
      const listed = yield* kernel.invoke(draftsList, {})
      assert.deepStrictEqual(listed.drafts, [])
      const byThread = yield* kernel.invoke(draftsList, { thread: 'thread-1' })
      assert.deepStrictEqual(byThread.drafts, [], 'even the thread filter does not surface the composer draft')
    }).pipe(Effect.provide(database)),
  )

  it.effect('two concurrent opens on one database create one draft, whatever order SQLite serialises them in', () =>
    withDatabaseFile(filename =>
      Effect.gen(function* () {
        const firstConnection = yield* Layer.build(databaseAt(filename))
        const secondConnection = yield* Layer.build(databaseAt(filename))
        const firstKernel = yield* Effect.provideContext(makeKernel([draftsPlugin]), firstConnection)
        const secondKernel = yield* Effect.provideContext(makeKernel([draftsPlugin]), secondConnection)

        const [opened, again] = yield* Effect.all(
          [
            openComposer(firstKernel, 'thread-1'),
            openComposer(secondKernel, 'thread-1', { participant: { id: 'bob', kind: 'human' }, scope: {}, correlationId: 'corr-bob' }),
          ],
          { concurrency: 2 },
        )

        assert.strictEqual(opened.draft.id, again.draft.id, 'both opens landed on the same draft')
        const rows = yield* Effect.provideContext(composerRows('thread-1'), firstConnection)
        assert.strictEqual(rows[0]?.count, 1, 'the unique index left exactly one composer row for the thread')
      }),
    ),
  )

  it.effect('refuses to open the composer when the configuration switches it off', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeDraftsPlugin({ composer: 'off' })])
      const refused = yield* openComposer(kernel, 'thread-1').pipe(Effect.flip)
      assert.strictEqual(refused._tag, 'DraftComposerOff')
      if (refused._tag !== 'DraftComposerOff') return
      assert.strictEqual(refused.reason, 'composer-off')
      assert.ok(refused.hint.includes('composer'), 'the hint names the setting to change')
    }).pipe(Effect.provide(database)),
  )

  it.effect('leaves a named draft of the same thread alone and keeps it listed', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([draftsPlugin])
      const named = yield* createDraft(kernel, { text: 'a plan', thread: 'thread-1' }, alice)
      const composer = yield* openComposer(kernel, 'thread-1')

      assert.notStrictEqual(composer.draft.id, named.draft.id, 'the get-or-create never reuses a named draft')
      const listed = yield* kernel.invoke(draftsList, { thread: 'thread-1' })
      assert.deepStrictEqual(
        listed.drafts.map(draft => draft.id),
        [named.draft.id],
        'the named draft stays listed, the composer draft stays out',
      )
      const read = yield* kernel.invoke(draftsGet, { draftId: composer.draft.id })
      assert.strictEqual(read.draft.thread, 'thread-1')
    }).pipe(Effect.provide(database)),
  )
})
