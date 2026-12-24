import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsList } from '@notrecode/runs'
import { type Message, messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Schedule, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { agentRun } from '../src/index.ts'
import { agentQueueAdd, agentQueueList, agentQueuePause, agentQueueSend } from '../src/queue-contracts.ts'
import { scratch, session, settled } from './harness.ts'

/**
 * The message queue with two servers on one home (2026-12-24: a server that started while another was sending put the
 * row back and sent it too). A claim says until when it holds: a live sender keeps its row, a dead one's is settled,
 * and the thread stores one post per row whoever sends it.
 */

const model = 'scripted/default'
const loop = { agents: [{ id: 'default', model }] }

const texts = (messages: ReadonlyArray<Message>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [`${message.author.kind}:${part.text}`] : [])))

const messagesOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 500 }), page => texts(page.messages)))

const rowOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(agentQueueList, { threadId }), found => found.messages[0]))

const often = Schedule.spaced('20 millis')

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 10_000)

interface Gate {
  readonly reached: Deferred.Deferred<void>
  readonly release: Deferred.Deferred<void>
}
const gate = Effect.gen(function* () {
  return { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() } satisfies Gate
})

/** Holds this server's post of `mail` until `release`: a sender stalled right before its post. */
const holdsPost = (held: Gate) =>
  definePlugin({
    id: 'fixture-holds-post',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(messagesSend).prepare({
        name: 'fixture-holds-post',
        map: input =>
          input.parts.some(part => part._tag === 'Text' && part.text === 'mail')
            ? Deferred.succeed(held.reached, undefined).pipe(Effect.andThen(Deferred.await(held.release)), Effect.as(input))
            : Effect.succeed(input),
      }),
    ]),
  })

/** Says when this server's recovery looked at `threadId`, a thread it reaches after it settled what was being sent. */
const saysRecovered = (threadId: string, recovered: Deferred.Deferred<void>) =>
  definePlugin({
    id: 'fixture-says-recovered',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(runsList).observe({
        name: 'fixture-says-recovered',
        tap: event => (event._tag === 'Started' && event.input.threadId === threadId ? Effect.asVoid(Deferred.succeed(recovered, undefined)) : Effect.void),
      }),
    ]),
  })

/** The home's database, to write what a server that died left: no test can make a process die between two statements. */
const database = Effect.gen(function* () {
  const sql = yield* Deferred.make<SqlClient.SqlClient>()
  const plugin = definePlugin({
    id: 'fixture-database',
    version: '1.0.0',
    setup: Effect.gen(function* () {
      yield* Deferred.succeed(sql, yield* SqlClient.SqlClient)

      return []
    }),
  })

  return { plugin, sql: Deferred.await(sql) }
})

/** A thread that ran one turn, so a settled row is sent without waiting for another. */
const ranOnce = Effect.gen(function* () {
  const kernel = yield* Kernel
  const thread = yield* kernel.invoke(threadsCreate, { title: 'two servers' })
  yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'first' }] })
  yield* settled((yield* kernel.invoke(agentRun, { threadId: thread.id })).runId)

  return thread.id
})

const answered = (threadId: string) =>
  messagesOf(threadId).pipe(Effect.repeat({ schedule: often, until: found => found.includes('agent:mail read') }), Effect.timeout('5 seconds'))
const once = ['human:first', 'agent:first done', 'human:mail', 'agent:mail read']

describe('the message queue with two servers on one home', () => {
  live('a server that starts while another is sending leaves the message to it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const held = yield* gate
      const recovered = yield* Deferred.make<void>()
      yield* session(
        { ...dirs, agentLoop: loop, plugins: [holdsPost(held)], turns: [{ text: ['first done'] }, { text: ['mail read'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* ranOnce
          yield* kernel.invoke(agentQueueAdd, { threadId, text: 'mail' })
          yield* Deferred.await(held.reached)
          const paused = yield* kernel.invoke(threadsCreate, { title: 'read last' })
          yield* kernel.invoke(agentQueuePause, { threadId: paused.id })
          yield* kernel.invoke(agentQueueAdd, { threadId: paused.id, text: 'waits' })
          yield* session(
            { ...dirs, agentLoop: loop, plugins: [saysRecovered(paused.id, recovered)], turns: [{ text: ['mail read'] }] },
            Effect.gen(function* () {
              yield* Deferred.await(recovered)
              const row = yield* rowOf(threadId)
              assert.strictEqual(row?.state, 'sending', 'the first server still sends it')
              assert.isNull(row?.retryAt, 'the end of a claim is not the time of a next try')
              yield* Deferred.succeed(held.release, undefined)
              assert.deepStrictEqual(yield* answered(threadId), once)
            }),
          )
        }),
      )
    }),
  )

  live('a slow send keeps its row past the time a claim holds', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const held = yield* gate
      const db = yield* database
      const agentLoop = { ...loop, queue: { claimMillis: 60 } }
      yield* session(
        { ...dirs, agentLoop, plugins: [holdsPost(held), db.plugin], turns: [{ text: ['first done'] }, { text: ['mail read'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const sql = yield* db.sql
          const threadId = yield* ranOnce
          yield* kernel.invoke(agentQueueAdd, { threadId, text: 'mail' })
          yield* Deferred.await(held.reached)
          const end = sql<{ readonly sending_until: number }>`SELECT sending_until FROM message_queue WHERE thread_id = ${threadId}`.pipe(
            Effect.map(rows => rows[0]?.sending_until ?? 0),
          )
          const first = yield* end
          yield* end.pipe(Effect.repeat({ schedule: often, until: now => now > first + 120 }))
          assert.strictEqual((yield* rowOf(threadId))?.state, 'sending')
          yield* Deferred.succeed(held.release, undefined)
          assert.deepStrictEqual(yield* answered(threadId), once)
        }),
      )
    }),
  )

  for (const ran of [true, false])
    live(`a sender that died before its post: a running server sends the message once (${ran ? 'after a turn' : 'on a new thread'})`, () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const db = yield* database
        yield* session(
          {
            ...dirs,
            agentLoop: { ...loop, queue: { claimMillis: 60 } },
            plugins: [db.plugin],
            turns: [...(ran ? [{ text: ['first done'] }] : []), { text: ['mail read'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const sql = yield* db.sql
            const threadId = ran ? yield* ranOnce : (yield* kernel.invoke(threadsCreate, { title: 'new' })).id
            yield* sql`INSERT INTO message_queue (id, thread_id, text, created_at, seq, state, sending_until) VALUES ('row', ${threadId}, 'mail', 1, 1, 'sending', 1)`
            assert.deepStrictEqual((yield* answered(threadId)).slice(-2), once.slice(-2))
            assert.lengthOf(yield* messagesOf(threadId), ran ? 4 : 2)
          }),
        )
      }),
    )

  live('a sender that died after its post: the message is uncertain, and one press posts it once more', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const db = yield* database
      yield* session(
        { ...dirs, agentLoop: { ...loop, queue: { claimMillis: 60 } }, plugins: [db.plugin], turns: [{ text: ['first done'] }, { text: ['mail read'] }] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const sql = yield* db.sql
          const threadId = yield* ranOnce
          const first = (yield* kernel.invoke(messagesList, { thread: threadId, limit: 1 })).messages[0]
          assert.isDefined(first)
          // What the dead sender posted, under the row's id: here the thread's first message stands in for it.
          yield* sql`UPDATE messages SET correlation_id = 'row' WHERE id = ${first?.id ?? ''}`
          yield* sql`INSERT INTO message_once (thread_id, once, message_id) VALUES (${threadId}, 'row', ${first?.id ?? ''})`
          yield* sql`INSERT INTO message_queue (id, thread_id, text, created_at, seq, state, sending_until) VALUES ('row', ${threadId}, 'mail', 1, 1, 'sending', 1)`
          const row = yield* rowOf(threadId).pipe(Effect.repeat({ schedule: often, until: found => found?.state !== 'sending' }), Effect.timeout('5 seconds'))
          assert.strictEqual(row?.state, 'uncertain')
          assert.isNull(row?.retryAt)
          assert.deepStrictEqual(yield* messagesOf(threadId), ['human:first', 'agent:first done'], 'nothing is sent again on its own')
          yield* kernel.invoke(agentQueueSend, { threadId, id: 'row' })
          assert.deepStrictEqual(yield* answered(threadId), once)
        }),
      )
    }),
  )

  live('a sender that stalled past its time and still posts adds no second message', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const held = yield* gate
      const db = yield* database
      const slow = { ...loop, queue: { claimMillis: 600_000, retryMillis: [600_000] } }
      yield* session(
        {
          ...dirs,
          agentLoop: slow,
          plugins: [holdsPost(held), db.plugin],
          turns: [{ text: ['first done'] }, { text: ['mail read'] }, { text: ['mail read'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const sql = yield* db.sql
          const threadId = yield* ranOnce
          yield* kernel.invoke(agentQueueAdd, { threadId, text: 'mail' })
          yield* Deferred.await(held.reached)
          // Its process stood still: the end of its claim passed and it moved nothing on.
          yield* sql`UPDATE message_queue SET sending_until = 1 WHERE thread_id = ${threadId}`
          yield* session(
            { ...dirs, agentLoop: { ...loop, queue: { claimMillis: 60 } }, turns: [{ text: ['mail read'] }] },
            Effect.gen(function* () {
              assert.deepStrictEqual(yield* answered(threadId), once)
              yield* Deferred.succeed(held.release, undefined)
              yield* rowOf(threadId).pipe(Effect.repeat({ schedule: often, until: row => row === undefined }), Effect.timeout('5 seconds'))
            }),
          )
          const posts = (yield* messagesOf(threadId)).filter(text => text === 'human:mail')
          assert.lengthOf(posts, 1)
        }),
      )
    }),
  )
})
