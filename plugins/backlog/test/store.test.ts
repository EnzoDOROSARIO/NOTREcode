import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import type { Activity, Comment } from '../src/contracts.ts'
import { makeStore, migrations } from '../src/store.ts'

const actor = { id: 'local', kind: 'human' }

describe('backlog store', () => {
  it.live('orders activity by time, then by insertion when two writes share a millisecond', () =>
    Effect.scoped(
      Effect.provide(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* Effect.forEach(migrations, migration => migration.run, { discard: true })
          const store = makeStore(sql)
          const write = (id: string, text: string) =>
            store.addActivity({ id, item: 'aaaa', at: 100, actor, kind: 'created', text, onBehalfOf: null, reason: null } satisfies Activity)

          // The first id sorts after the second lexically: only insertion order keeps `first` before `second`.
          yield* write('zzzz', 'first')
          yield* write('aaaa', 'second')

          const activity = yield* store.activity('aaaa')
          assert.deepStrictEqual(
            activity.map(entry => entry.text),
            ['first', 'second'],
          )
        }),
        SqlitePlatform.node({ filename: ':memory:' }),
      ),
    ),
  )

  it.live('orders comments by time, then by insertion when two are written in the same millisecond', () =>
    Effect.scoped(
      Effect.provide(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* Effect.forEach(migrations, migration => migration.run, { discard: true })
          const store = makeStore(sql)
          const write = (id: string, body: string) => store.addComment({ id, item: 'aaaa', at: 100, author: actor, body, externalId: null } satisfies Comment)

          // The first id sorts after the second lexically: only insertion order keeps `question` before `answer`.
          yield* write('zzzz', 'question')
          yield* write('aaaa', 'answer')

          const comments = yield* store.comments('aaaa')
          assert.deepStrictEqual(
            comments.map(comment => comment.body),
            ['question', 'answer'],
          )
        }),
        SqlitePlatform.node({ filename: ':memory:' }),
      ),
    ),
  )
})
