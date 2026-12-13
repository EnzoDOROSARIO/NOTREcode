import { assert, describe, it } from '@effect/vitest'
import type { OperationDef, StreamKind, UnaryKind } from '@notrecode/kernel/operation'
import { type RunDetail, type RunEvent, runsGet, runsWatch } from '@notrecode/runs/contracts'
import { Effect, Option, Schema, Stream } from 'effect'
import { type ReplCalls, turns } from '../../src/cli/turn.ts'

const threadId = 'thread-queued'
const first = 'run-first'

const detail = (runId: string, kind: string, thread: string | null): RunDetail => ({
  runId,
  kind,
  threadId: thread,
  state: 'running',
  reason: null,
  pendingApproval: null,
  pendingWait: null,
  createdAt: 1,
  updatedAt: 2,
  input: null,
  output: null,
  pin: { identity: 'queued-turn', plugins: [] },
  activities: [],
  redrives: 0,
})

const runs = new Map([
  [first, detail(first, 'agent.external.claude-code', threadId)],
  ['run-elsewhere', detail('run-elsewhere', 'agent.external.claude-code', 'thread-other')],
  ['run-tool', detail('run-tool', 'tools.shell', threadId)],
  ['run-queued', detail('run-queued', 'agent.external.claude-code', threadId)],
])

const lifecycle = (runId: string, state: 'running' | 'completed', cursor: number): RunEvent => ({
  cursor,
  runId,
  at: cursor,
  event: { _tag: 'Lifecycle', state, reason: null, pendingApproval: null },
})

const answering = <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, value: Schema.Json) =>
  Schema.decodeUnknownEffect(operation.output)(value).pipe(Effect.orDie)

const delivering = <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, values: ReadonlyArray<Schema.Json>) =>
  Stream.mapEffect(Stream.fromIterable(values), value => Schema.decodeUnknownEffect(operation.output)(value).pipe(Effect.orDie))

/** The journal as a REPL sees it after a queued steer: its own turn ends, other threads and other kinds run, then the next turn. */
const kernel = (): ReplCalls => ({
  invoke: (operation, input) => {
    if (operation.id !== runsGet.id) return Effect.die(`the fake kernel was not asked for ${operation.id}`)
    const asked = Schema.decodeUnknownOption(runsGet.input)(input)
    return answering(operation, Option.match(asked, { onNone: () => null, onSome: each => runs.get(each.runId) ?? null }))
  },
  stream: operation =>
    operation.id === runsWatch.id
      ? delivering(operation, [
          lifecycle(first, 'completed', 1),
          lifecycle('run-elsewhere', 'running', 2),
          lifecycle('run-tool', 'running', 3),
          lifecycle('run-queued', 'running', 4),
        ])
      : Stream.die(`the fake kernel was not asked to stream ${operation.id}`),
  invokeEncoded: () => Effect.die('the fake kernel serves no encoded calls'),
  streamEncoded: () => Stream.die('the fake kernel serves no encoded streams'),
})

// QA 2026-12-11 row 10: after `[steer sent: queued as the next turn]` the REPL returned to its prompt and never printed
// the queued turn's answer; it was only in the journal. The REPL now follows the turn this finds.
describe('the turn a queued steer starts', () => {
  it.effect('is the next turn of the same thread, not the one it followed, another thread or another run kind', () =>
    Effect.gen(function* () {
      const next = yield* turns.nextRun({ kernel: kernel(), threadId, after: first })
      assert.deepStrictEqual(next, Option.some('run-queued'))
    }),
  )
})
