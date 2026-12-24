import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { sessionMarkerKind, sessionSpentKind } from '@notrecode/agent-runtime-contracts/ids'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { ExternalThreadHistory } from '../src/history.ts'

const claude: Invocation = { participant: { id: 'agent:claude-code', kind: 'agent' }, scope: {}, correlationId: 'corr-claude' }

/**
 * Seen live 2026-12-24: a turn's start and every steer ask for the newest messages that carry the CLI's session. A thread
 * with fewer than one page of them was read whole: 5 in 69,942 messages, 16 s cold, with the server's one connection held.
 */
describe("the CLI session's markers in a long thread", () => {
  for (const kind of [sessionMarkerKind, sessionSpentKind])
    it.live(`${kind} is found without reading the thread`, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'markers.db')
        yield* Effect.gen(function* () {
          const kernel = yield* makeKernelWithBus([threadsPlugin])
          const sql = yield* SqlClient.SqlClient
          const thread = yield* kernel.invoke(threadsCreate, { title: 'one session, long history' })
          const session = { agent: 'claude-code', sessionId: 'session-1' }
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Extension', kind: sessionMarkerKind, data: session }] })

          const statements: Array<string> = []
          const recording = Tracer.make({
            span: options => {
              const span = new Tracer.NativeSpan(options)
              const attribute = span.attribute.bind(span)
              span.attribute = (key, value) => {
                if (key === 'db.query.text' && typeof value === 'string' && /FROM messages\b.*ORDER BY/su.test(value)) statements.push(value)
                attribute(key, value)
              }
              return span
            },
          })
          const found = yield* ExternalThreadHistory.newestMarked({ threadId: thread.id, kind, pick: messages => messages.at(-1)?.seq ?? null }).pipe(
            Effect.provideService(Kernel, kernel),
            Effect.provideService(Tracer.Tracer, recording),
          )
          assert.strictEqual(found, kind === sessionMarkerKind ? 1 : null)

          const [statement] = statements
          if (statement === undefined) return assert.fail('the read sends one statement')
          const parameters = Array.from({ length: statement.split('?').length - 1 }, () => thread.id)
          const plan = yield* sql.unsafe<{ readonly detail: string }>(`EXPLAIN QUERY PLAN ${statement}`, parameters)
          const steps = plan.map(step => step.detail).join('\n')
          assert.include(steps, 'message_marks', steps)
          assert.include(steps, '(thread_id=? AND seq=?)', steps)
        }).pipe(withInvocation(claude), Effect.provide(SqlitePlatform.node({ filename })))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    )
})
