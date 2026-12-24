import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import { type MessagePart, messagesSend, threadsTurns } from '../src/contracts.ts'
import { agentRedactionPlugin, threadsPlugin } from '../src/index.ts'
import { agent, alice, createThread, database, send, text } from './harness.ts'

/**
 * `threads.turns`: every turn of a thread as one light row — the message a person sent, its time, a short label, the start
 * of what answered it and what that answer did — so a rail over a whole thread costs one read instead of every page. The
 * bodies stay on the server: a tool call with a large payload must not ride along, and an agent reads the labels redacted
 * as it reads the messages themselves.
 */

const turns = (kernel: Parameters<typeof createThread>[0], thread: string) => kernel.invoke(threadsTurns, { thread }).pipe(withInvocation(alice))

describe('threads.turns', () => {
  it.live('reads one row per turn of the whole thread, oldest first, without the bodies', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'First: the build\nand its notes')
      yield* kernel
        .invoke(messagesSend, {
          thread: thread.id,
          parts: [
            { _tag: 'Text', text: 'Answer 1: renamed the helper.' },
            { _tag: 'ToolCall', callId: 'c1', tool: 'fs.write', input: { path: '/a', body: 'x'.repeat(4000) } },
            { _tag: 'ToolResult', callId: 'c1', output: { ok: true }, isError: false },
          ],
        })
        .pipe(withInvocation(agent))
      yield* send(kernel, thread.id, 'Second: the tests')
      yield* kernel
        .invoke(messagesSend, {
          thread: thread.id,
          parts: [
            { _tag: 'ToolCall', callId: 'c2', tool: 'shell.run', input: { command: 'pnpm test' } },
            { _tag: 'ToolResult', callId: 'c2', output: { code: 1 }, isError: true },
          ],
        })
        .pipe(withInvocation(agent))

      const answer = yield* turns(kernel, thread.id)
      assert.strictEqual(answer.thread, thread.id)
      assert.deepStrictEqual(
        answer.turns.map(turn => [turn.seq, turn.label, turn.state, turn.failed]),
        [
          [1, 'First: the build and its notes', 'edited', false],
          [3, 'Second: the tests', 'commands', true],
        ],
      )
      // The start of the answer, one line, and nothing else of it: the 4 kB tool payload is not in the answer.
      assert.strictEqual(answer.turns[0]?.preview, 'Answer 1: renamed the helper.')
      assert.strictEqual(answer.turns[1]?.preview, '')
      assert.deepStrictEqual(new Set(answer.turns.map(turn => turn.by)), new Set(['alice']), 'each turn names who sent it')
      assert.notInclude(JSON.stringify(answer), 'x'.repeat(100), 'no message body travels with the turns')
      assert.isBelow(JSON.stringify(answer).length, 2000, 'a thread of two turns reads a couple of hundred bytes')
      // A question tool is what a person is asked with, whatever the turn's other tools did.
      yield* kernel
        .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'ToolCall', callId: 'c3', tool: 'questions.ask', input: { question: 'Which?' } }] })
        .pipe(withInvocation(agent))
      const more = yield* turns(kernel, thread.id)
      assert.strictEqual(more.turns.length, 2, 'a question asked inside a turn opens no turn of its own')
      assert.strictEqual(more.turns.at(-1)?.question, true, 'the turn that asked a person something says so')
      // A person's message with no words still names its turn.
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: '   ' }] }).pipe(withInvocation(alice))
      const blank = yield* turns(kernel, thread.id)
      assert.strictEqual(blank.turns.at(-1)?.label, 'User message')
      // The newest turns alone, still oldest first, with the same rows a whole read gives them.
      const newest = yield* kernel.invoke(threadsTurns, { thread: thread.id, last: 2 }).pipe(withInvocation(alice))
      assert.deepStrictEqual(newest.turns, blank.turns.slice(-2))
      // A long message is clipped where the rail stops reading it.
      yield* send(kernel, thread.id, 'w'.repeat(400))
      const clipped = yield* turns(kernel, thread.id)
      assert.strictEqual(clipped.turns.at(-1)?.label.length, 120)
      assert.match(clipped.turns.at(-1)?.label ?? '', /…$/u)
    }).pipe(Effect.provide(database)),
  )

  it.live('refuses a thread this caller may not read, and redacts the labels an agent reads', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, agentRedactionPlugin()])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'key sk-live1234567890abcdef')

      const refused = yield* kernel.invoke(threadsTurns, { thread: 'no-such-thread' }).pipe(withInvocation(alice), Effect.flip)
      assert.strictEqual(refused._tag, 'ThreadNotFound')
      assert.include(refused.hint, 'threads list', 'the refusal names how to find the right id')

      const human = yield* turns(kernel, thread.id)
      assert.strictEqual(human.turns[0]?.label, 'key sk-live1234567890abcdef')
      const bot = yield* kernel.invoke(threadsTurns, { thread: thread.id }).pipe(withInvocation(agent))
      assert.strictEqual(bot.turns[0]?.label, 'key [redacted]', 'an agent reads the redacted label, as it reads the message')
    }).pipe(Effect.provide(database)),
  )

  it.live('answers an empty list for a thread nobody wrote in yet', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [text('only the agent spoke')] }).pipe(withInvocation(agent))
      const answer = yield* turns(kernel, thread.id)
      assert.deepStrictEqual(answer.turns, [], 'a thread whose turns a person never opened has no marks')
    }).pipe(Effect.provide(database)),
  )

  // 2026-12-23: every message of a running agent makes an open page ask, and one read of the 62k-message orchestrator
  // thread copied its 98 MB of bodies into a temporary table and a sort: 317 MB written, the server silent meanwhile.
  it.live('never carries a message body through a temporary table or a sort of the whole thread', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'One')
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [text('Answer one')] }).pipe(withInvocation(agent))
      const statements: Array<string> = []
      const recording = Tracer.make({
        span: options => {
          const span = new Tracer.NativeSpan(options)
          const attribute = span.attribute.bind(span)
          span.attribute = (key, value) => {
            if (key === 'db.query.text' && typeof value === 'string' && value.includes('FROM messages') && value.includes('parts')) statements.push(value)
            attribute(key, value)
          }
          return span
        },
      })
      yield* turns(kernel, thread.id).pipe(Effect.provideService(Tracer.Tracer, recording))
      yield* kernel.invoke(threadsTurns, { thread: thread.id, last: 1 }).pipe(withInvocation(alice), Effect.provideService(Tracer.Tracer, recording))
      assert.strictEqual(statements.length, 1, 'the whole read; the newest turns are among what it kept')
      const sql = yield* SqlClient.SqlClient
      for (const statement of statements) {
        const plan = yield* sql.unsafe<{ readonly id: number; readonly parent: number; readonly detail: string }>(
          `EXPLAIN QUERY PLAN ${statement}`,
          Array.from({ length: statement.split('?').length - 1 }, () => 1),
        )
        // A subquery run for one turn may sort that turn's few values; anything held for the thread as a whole may not.
        const perTurn = (id: number): boolean => {
          const step = plan.find(row => row.id === id)
          return step !== undefined && (step.detail.startsWith('CORRELATED') || perTurn(step.parent))
        }
        const whole = plan.filter(step => /^(?:MATERIALIZE|USE TEMP B-TREE)/u.test(step.detail) && !perTurn(step.parent))
        assert.deepStrictEqual(
          whole.map(step => step.detail),
          [],
          plan.map(step => step.detail).join('\n'),
        )
      }
    }).pipe(Effect.provide(database)),
  )

  // 2026-12-24: each page that opened a long thread read all its bodies again, 5 to 14 s with the server silent.
  it.live('reads a message once: later reads fold only what came since, into the turn still going on', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const answers = (...parts: ReadonlyArray<MessagePart>) => kernel.invoke(messagesSend, { thread: thread.id, parts }).pipe(withInvocation(agent))
      yield* send(kernel, thread.id, 'One')
      yield* answers(text('Answer one'))
      yield* send(kernel, thread.id, 'Two')
      const first = yield* turns(kernel, thread.id)
      // Reading any of these bodies again fails: they are no JSON any more.
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE messages SET parts = '"Text" "ToolCall" no JSON' WHERE thread_id = ${thread.id}`
      assert.deepStrictEqual((yield* turns(kernel, thread.id)).turns, first.turns)

      yield* answers(text('Answer two'), { _tag: 'ToolCall', callId: 'c1', tool: 'fs.write', input: {} })
      yield* turns(kernel, thread.id)
      yield* answers(text('More of it'), { _tag: 'ToolResult', callId: 'c1', output: {}, isError: true })
      const grown = yield* turns(kernel, thread.id)
      assert.deepStrictEqual(
        grown.turns.map(turn => [turn.seq, turn.label, turn.preview, turn.state, turn.failed]),
        [
          [1, 'One', 'Answer one', 'answered', false],
          [3, 'Two', 'Answer two', 'edited', true],
        ],
      )
    }).pipe(Effect.provide(database)),
  )

  it.live('works a long thread out in parts, and two pages opening it at once read the same turns', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'Question 1')
      const sql = yield* SqlClient.SqlClient
      // One turn of 400 messages, longer than a part, then short ones up to 1,000.
      yield* sql`WITH RECURSIVE n(seq) AS (SELECT 2 UNION ALL SELECT seq + 1 FROM n WHERE seq < 1000)
        INSERT INTO messages (id, thread_id, seq, parts, author, on_behalf_of, chain, correlation_id, at)
        SELECT 'm' || seq, ${thread.id}, seq,
          json_array(json_object('_tag', 'Text', 'text', CASE WHEN seq > 400 AND seq % 10 = 1 THEN 'Question ' ELSE 'Answer ' END || seq)),
          CASE WHEN seq > 400 AND seq % 10 = 1 THEN ${JSON.stringify({ id: 'alice', kind: 'human' })} ELSE ${JSON.stringify({ id: 'bot', kind: 'agent' })} END,
          NULL, NULL, 'c' || seq, seq FROM n`
      const [one, other] = yield* Effect.all([turns(kernel, thread.id), turns(kernel, thread.id)], { concurrency: 'unbounded' })
      const expected = [
        [1, 'Question 1', 'Answer 2'],
        ...Array.from({ length: 60 }, (_, at) => 401 + at * 10).map(seq => [seq, `Question ${seq}`, `Answer ${seq + 1}`]),
      ]
      assert.deepStrictEqual(
        one.turns.map(turn => [turn.seq, turn.label, turn.preview]),
        expected,
      )
      assert.deepStrictEqual(other.turns, one.turns)
    }).pipe(Effect.provide(database)),
  )

  it.live('reads from one turn on, that turn with what came after it, and the same rows as the whole read', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      const answers = (...parts: ReadonlyArray<MessagePart>) => kernel.invoke(messagesSend, { thread: thread.id, parts }).pipe(withInvocation(agent))
      yield* send(kernel, thread.id, 'One')
      yield* answers(text('Answer one'))
      yield* send(kernel, thread.id, 'Two')
      // Names `"Text"` in a tool's input and carries no words: the preview is the message after it.
      yield* answers({ _tag: 'ToolCall', callId: 'c1', tool: 'fs.write', input: { kind: 'Text' } })
      yield* answers(text('Answer two,'), text('its second part'))
      yield* answers(text('A later answer'))
      yield* send(kernel, thread.id, 'Three')

      const whole = yield* turns(kernel, thread.id)
      assert.deepStrictEqual(
        whole.turns.map(turn => [turn.seq, turn.label, turn.preview, turn.state]),
        [
          [1, 'One', 'Answer one', 'answered'],
          [3, 'Two', 'Answer two,', 'edited'],
          [7, 'Three', '', 'answered'],
        ],
      )
      const later = yield* kernel.invoke(threadsTurns, { thread: thread.id, from: 3 }).pipe(withInvocation(alice))
      assert.deepStrictEqual(later.turns, whole.turns.slice(1))
    }).pipe(Effect.provide(database)),
  )
})
