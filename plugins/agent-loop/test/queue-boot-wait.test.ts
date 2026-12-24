import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { agentRun } from '../src/contracts.ts'
import { agentQueuePause } from '../src/queue-contracts.ts'
import { scratch, session } from './harness.ts'

/**
 * A server on code from before `sending_until` shares the home and says nothing about how long it holds a row, so a
 * starting server cannot tell a row it is sending from one whose sender is gone. It waits as long as a claim holds.
 *
 * The queue looks at its rows every 5 seconds of test time, so each `looked` below moves the clock by up to 5 seconds. With
 * the default wait of 30 seconds, two looks and the time between them ended exactly when the wait did, and the host's speed
 * decided which came first. The claim here is the longest the setting takes, so looking uses up next to nothing of it.
 */

const agents = [{ id: 'default', model: 'scripted/default' }]
const claimMillis = 600_000
/** Two of these are the whole wait. */
const halfTheWait = claimMillis / 2

const clocked = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.effect(name, () => Effect.scoped(Effect.provide(Effect.andThen(TestClock.setTime(1_000_000), test()), NodeServices.layer)), 10_000)

const messagesOf = Effect.fnUntraced(function* (threadId: string) {
  const { messages } = yield* (yield* Kernel).invoke(messagesList, { thread: threadId, limit: 500 })

  return messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [`${message.author.kind}:${part.text}`] : [])))
})

/** Asks again until `done`, without moving the clock. */
const until = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean) =>
  read.pipe(
    Effect.tap(() => Effect.yieldNow),
    Effect.repeat({ until: done }),
  )

/** Asks again until `done`, and lets a little test time pass before each time. */
const untilLater = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean) => until(Effect.andThen(TestClock.adjust('100 millis'), read), done)

interface Server {
  readonly kernel: Kernel['Service']
  readonly sql: SqlClient.SqlClient
}

/** One server lifetime on the home, with its database: the older server's statements are written as it writes them. */
const server = <A, E>(
  dirs: { readonly home: string; readonly workspace: string },
  turns: ReadonlyArray<string>,
  use: (server: Server) => Effect.Effect<A, E, Kernel>,
) =>
  Effect.gen(function* () {
    const database = yield* Deferred.make<SqlClient.SqlClient>()
    const plugin = definePlugin({
      id: 'fixture-database',
      version: '1.0.0',
      setup: Effect.gen(function* () {
        yield* Deferred.succeed(database, yield* SqlClient.SqlClient)

        return []
      }),
    })
    return yield* session(
      { ...dirs, agentLoop: { agents, queue: { claimMillis } }, plugins: [plugin], turns: turns.map(text => ({ text: [text] })) },
      Effect.gen(function* () {
        return yield* use({ kernel: yield* Kernel, sql: yield* Deferred.await(database) })
      }),
    )
  })

/** A row an older server is sending: it writes no time. */
const taken = (sql: SqlClient.SqlClient, row: { readonly id: string; readonly threadId: string; readonly text: string; readonly seq: number }) =>
  sql`INSERT INTO message_queue (id, thread_id, text, created_at, seq, state) VALUES (${row.id}, ${row.threadId}, ${row.text}, 1, ${row.seq}, 'sending')`

/** Leaves a lapsed row on a paused thread and returns once this server put it back in line: it has looked at every row. */
const looked = Effect.fnUntraced(function* ({ kernel, sql }: Server) {
  const thread = yield* kernel.invoke(threadsCreate, { title: 'mark' })
  yield* kernel.invoke(agentQueuePause, { threadId: thread.id })
  yield* sql`INSERT INTO message_queue (id, thread_id, text, created_at, seq, state, sending_until) VALUES (${thread.id}, ${thread.id}, 'mark', 1, 900, 'sending', 0)`
  yield* untilLater(sql`SELECT id FROM message_queue WHERE id = ${thread.id} AND state = 'queued'`, rows => rows.length === 1)
})

const statesOf = (sql: SqlClient.SqlClient, threadId: string) =>
  Effect.map(sql<{ readonly text: string; readonly state: string }>`SELECT text, state FROM message_queue WHERE thread_id = ${threadId} ORDER BY seq`, rows =>
    rows.map(row => `${row.text}: ${row.state}`),
  )

/** A thread whose last turn completed; an older server is sending `mail` there, and `later` waits behind it. */
const twoRows = (dirs: { readonly home: string; readonly workspace: string }) =>
  server(dirs, ['first done'], ({ kernel, sql }) =>
    Effect.gen(function* () {
      const thread = yield* kernel.invoke(threadsCreate, { title: 'shared' })
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'first' }] })
      yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
      yield* taken(sql, { id: 'older', threadId: thread.id, text: 'mail', seq: 1 })
      yield* sql`INSERT INTO message_queue (id, thread_id, text, created_at, seq, state) VALUES ('later', ${thread.id}, 'later', 1, 2, 'queued')`

      return thread.id
    }),
  )

const before = ['human:first', 'agent:first done']
const waiting = ['mail: sending', 'later: queued']

/** The post of an older server: under the row's id, as every send of the queue. */
const olderPosts = (kernel: Kernel['Service'], threadId: string) =>
  kernel
    .invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'mail' }] })
    .pipe(withInvocation({ participant: { id: 'local', kind: 'human' }, scope: {}, correlationId: 'older' }))

describe('a server that starts while a row is being sent without a time', () => {
  clocked('an older server that finishes within the wait: its message goes out once, and the next one after it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const threadId = yield* twoRows(dirs)
      yield* server(dirs, ['mail done', 'later done'], running =>
        Effect.gen(function* () {
          const { kernel, sql } = running
          yield* looked(running)
          assert.deepStrictEqual(yield* statesOf(sql, threadId), waiting, 'left to the older server, and nothing overtakes it')
          yield* olderPosts(kernel, threadId)
          yield* sql`DELETE FROM message_queue WHERE id = 'older'`
          yield* kernel.invoke(agentRun, { threadId, wait: true })
          const all = [...before, 'human:mail', 'agent:mail done', 'human:later', 'agent:later done']
          yield* until(messagesOf(threadId), texts => texts.includes('agent:later done'))
          yield* TestClock.adjust(claimMillis)
          yield* looked(running)
          assert.deepStrictEqual(yield* messagesOf(threadId), all)
          assert.deepStrictEqual(yield* statesOf(sql, threadId), [])
        }),
      )
    }),
  )

  clocked('an older server that is gone: its message goes out after the wait, then the next one', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const threadId = yield* twoRows(dirs)
      yield* server(dirs, ['mail done', 'later done'], running =>
        Effect.gen(function* () {
          yield* looked(running)
          yield* TestClock.adjust(halfTheWait)
          yield* looked(running)
          assert.deepStrictEqual(yield* statesOf(running.sql, threadId), waiting)
          yield* TestClock.adjust(halfTheWait)
          yield* untilLater(messagesOf(threadId), texts => texts.includes('agent:later done'))
          assert.deepStrictEqual(yield* messagesOf(threadId), [...before, 'human:mail', 'agent:mail done', 'human:later', 'agent:later done'])
        }),
      )
    }),
  )

  clocked('an older server that posted after this start and is gone: the message is uncertain and is not sent again', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const threadId = yield* twoRows(dirs)
      yield* server(dirs, [], running =>
        Effect.gen(function* () {
          yield* looked(running)
          yield* olderPosts(running.kernel, threadId)
          yield* TestClock.adjust(claimMillis)
          yield* looked(running)
          assert.strictEqual((yield* statesOf(running.sql, threadId))[0], 'mail: uncertain')
          assert.lengthOf(
            (yield* messagesOf(threadId)).filter(text => text === 'human:mail'),
            1,
          )
        }),
      )
    }),
  )

  clocked('a second start within the wait begins it again', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const threadId = yield* twoRows(dirs)
      yield* server(dirs, [], running => Effect.andThen(looked(running), TestClock.adjust(halfTheWait)))
      yield* server(dirs, ['mail done', 'later done'], running =>
        Effect.gen(function* () {
          yield* looked(running)
          yield* TestClock.adjust(halfTheWait)
          yield* looked(running)
          assert.deepStrictEqual(yield* statesOf(running.sql, threadId), waiting)
          yield* TestClock.adjust(halfTheWait)
          yield* untilLater(messagesOf(threadId), texts => texts.includes('agent:later done'))
          assert.deepStrictEqual(yield* messagesOf(threadId), [...before, 'human:mail', 'agent:mail done', 'human:later', 'agent:later done'])
        }),
      )
    }),
  )

  clocked('a row left without a time while this server runs waits for the next start, and is settled after it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const threadId = yield* server(dirs, [], running =>
        Effect.gen(function* () {
          const thread = yield* running.kernel.invoke(threadsCreate, { title: 'defect' })
          yield* running.kernel.invoke(agentQueuePause, { threadId: thread.id })
          yield* looked(running)
          yield* taken(running.sql, { id: 'defect', threadId: thread.id, text: 'mail', seq: 1 })
          yield* TestClock.adjust(2 * claimMillis)
          yield* looked(running)
          assert.deepStrictEqual(yield* statesOf(running.sql, thread.id), ['mail: sending'])

          return thread.id
        }),
      )
      yield* server(dirs, [], running =>
        Effect.gen(function* () {
          yield* looked(running)
          yield* TestClock.adjust(claimMillis)
          yield* looked(running)
          assert.deepStrictEqual(yield* statesOf(running.sql, threadId), ['mail: queued'])
        }),
      )
    }),
  )
})
