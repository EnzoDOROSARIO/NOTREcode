import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { threadsArchive, threadsList } from '../src/contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { alice, createThread, database, send } from './harness.ts'

/** The statements that read `messages` while `effect` runs. */
const messageReads = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const statements: Array<string> = []
    const recording = Tracer.make({
      span: options => {
        const span = new Tracer.NativeSpan(options)
        const attribute = span.attribute.bind(span)
        span.attribute = (key, value) => {
          if (key === 'db.query.text' && typeof value === 'string' && /FROM messages\b/u.test(value)) statements.push(value)
          attribute(key, value)
        }
        return span
      },
    })
    const answer = yield* effect.pipe(Effect.provideService(Tracer.Tracer, recording))

    return { answer, statements }
  })

describe('the drafts of threads.list', () => {
  it.effect('names exactly the threads with no message, archived ones included', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const lengths = [0, 3, 1, 0, 7, 0, 2, 1]
      const created = yield* Effect.forEach(lengths, (length, index) =>
        Effect.gen(function* () {
          const thread = yield* createThread(kernel, { title: `Thread ${index}` })
          for (let sent = 0; sent < length; sent += 1) yield* send(kernel, thread.id, `message ${sent}`)
          // The last four are archived: two that were written in, one draft, and one more with a single message.
          if (index >= 4) yield* kernel.invoke(threadsArchive, { thread: thread.id }).pipe(withInvocation(alice))

          return { id: thread.id, length }
        }),
      )
      const drafts = created.filter(thread => thread.length === 0).map(thread => thread.id)

      const everything = yield* kernel.invoke(threadsList, { includeArchived: true })
      assert.strictEqual(everything.threads.length, lengths.length)
      assert.deepStrictEqual([...(everything.empty ?? [])].sort(), [...drafts].sort())

      const open = yield* kernel.invoke(threadsList, {})
      assert.deepStrictEqual([...(open.empty ?? [])].sort(), [created[0]?.id, created[3]?.id].sort())
    }).pipe(Effect.provide(database)),
  )

  // 2026-12-23: the list counted every message of every thread it showed, only to tell which had none.
  it.effect('looks for one message per thread and counts none', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'hello')
      const { statements } = yield* messageReads(kernel.invoke(threadsList, {}))

      assert.strictEqual(statements.length, 1, statements.join('\n'))
      assert.notMatch(statements[0] ?? '', /COUNT\(|MAX\(/u)
      const sql = yield* SqlClient.SqlClient
      const plan = yield* sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${statements[0] ?? ''}`, ['[]'])
      const reads = plan.map(step => step.detail).filter(detail => /\bmessages\b/u.test(detail))
      assert.strictEqual(reads.length, 1)
      assert.match(reads[0] ?? '', /^SEARCH messages .*USING COVERING INDEX .*\(thread_id=\?\)/u)
    }).pipe(Effect.provide(database)),
  )
})
