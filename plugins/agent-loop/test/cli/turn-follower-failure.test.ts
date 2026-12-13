import { assert, describe, it } from '@effect/vitest'
import { agentEvents, agentRun, turnRunKind } from '../../src/contracts.ts'
import type { OperationDef, StreamKind, UnaryKind } from '@notrecode/kernel/operation'
import { type RunDetail, type RunEvent, type RunState, runsGet, runsWatch } from '@notrecode/runs/contracts'
import { type Message, messagesSend } from '@notrecode/threads/contracts'
import { Cause, Effect, Exit, Option, Schema, Stream } from 'effect'
import { CliFailure, failure } from '@notrecode/cli-plugin'
import { type ReplCalls, turns, type TurnEvent } from '../../src/cli/turn.ts'

const threadId = 'thread-follower-failure'
const runId = 'run-follower-failure'

/** The run the fake kernel reports: a turn that completed while its event stream was still being read. */
const completed: RunDetail = {
  runId,
  kind: turnRunKind,
  threadId,
  state: 'completed',
  reason: null,
  pendingApproval: null,
  pendingWait: null,
  createdAt: 1,
  updatedAt: 2,
  input: null,
  output: null,
  pin: { identity: 'follower-failure', plugins: [] },
  activities: [],
  redrives: 0,
}

const posted: Message = {
  id: 'message-follower-failure',
  thread: threadId,
  seq: 1,
  parts: [{ _tag: 'Text', text: 'count the files' }],
  author: { id: 'operator', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: 'correlation-follower-failure',
  at: 1,
}

const lifecycle = (state: RunState, cursor: number): RunEvent => ({
  cursor,
  runId,
  at: cursor,
  event: { _tag: 'Lifecycle', state, reason: null, pendingApproval: null },
})

/** A delta, then the failure of the subscription that carried it: what a dropped transport leaves behind mid-turn. */
const delta = { _tag: 'Delivery', cursor: 1, event: { _tag: 'TextDelta', runId, threadId, step: 0, delta: 'Partial answer' } } as const

/** The answer an operation's own output Schema accepts, so the fake cannot drift from the contract the turn reads. */
const answering = <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, value: Schema.Json) =>
  Schema.decodeUnknownEffect(operation.output)(value).pipe(Effect.orDie)

/** The same for a subscription: the deliveries it sends, decoded the way the CLI reads them. */
const delivering = <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, values: ReadonlyArray<Schema.Json>) =>
  Stream.mapEffect(Stream.fromIterable(values), value => Schema.decodeUnknownEffect(operation.output)(value).pipe(Effect.orDie))

/**
 * A kernel whose `agent.events` subscription hands over one delta and then fails, and whose journal reaches a terminal
 * state anyway, so nothing but the follower's own end says the transcript is incomplete.
 */
const kernel = (): ReplCalls => ({
  invoke: operation =>
    operation.id === messagesSend.id
      ? answering(operation, posted)
      : operation.id === agentRun.id
        ? answering(operation, { runId, started: true, state: 'running' })
        : operation.id === runsGet.id
          ? answering(operation, completed)
          : Effect.die(`the fake kernel was not asked for ${operation.id}`),
  stream: operation =>
    operation.id === agentEvents.id
      ? Stream.concat(delivering(operation, [delta]), Stream.fail(failure('the event stream was closed mid-turn', 'test fake')))
      : operation.id === runsWatch.id
        ? delivering(operation, [lifecycle('running', 2), lifecycle('completed', 3)])
        : Stream.die(`the fake kernel was not asked to stream ${operation.id}`),
  invokeEncoded: () => Effect.die('the fake kernel serves no encoded calls'),
  streamEncoded: () => Stream.die('the fake kernel serves no encoded streams'),
})

const failureOf = (exit: Exit.Exit<unknown, unknown>): CliFailure => {
  if (!Exit.isFailure(exit)) return assert.fail('the command ended successfully over a truncated transcript')
  const failure = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
  if (!(failure instanceof CliFailure)) return assert.fail(`the turn failed with ${String(failure)} instead of a CliFailure`)
  return failure
}

const record =
  (events: Array<TurnEvent>) =>
  ({ event }: { readonly event: TurnEvent }) =>
    Effect.sync(() => {
      events.push(event)
    })

/**
 * A follower that stops before the turn finished takes the rest of the transcript with it, so the command must say so:
 * it used to drop the events, wait out its flush bound and report success, and a `--json` consumer cannot tell a
 * partial answer from a complete one.
 */
describe('a turn stream failing mid-turn fails the command', () => {
  it.live(
    'an agent-events follower that fails after one delta fails the turn with a tail hint',
    () =>
      Effect.gen(function* () {
        const events: Array<TurnEvent> = []
        const exit = yield* turns
          .run({
            kernel: kernel(),
            threadId,
            start: { _tag: 'message', parts: [{ _tag: 'Text', text: 'count the files' }] },
            agent: undefined,
            model: undefined,
            decide: () => Effect.succeed('approve'),
            emit: record(events),
          })
          .pipe(Effect.exit)
        assert.include(failureOf(exit).hint, `notre threads tail ${threadId}`)
        // The delta read before the failure is still rendered, and the turn never reported its own end: the transcript
        // was truncated, not discarded, and nothing in the output says the answer is complete.
        assert.deepStrictEqual(events[0], { type: 'delta', text: 'Partial answer' })
        assert.isFalse(events.some(event => event.type === 'turn_finish'))
      }),
    15_000,
  )

  it.live(
    'the same stream failing during a follow fails the follow with a tail hint',
    () =>
      Effect.gen(function* () {
        const events: Array<TurnEvent> = []
        const exit = yield* turns.attach({ kernel: kernel(), threadId, runId, after: undefined, emit: record(events) }).pipe(Effect.exit)
        assert.include(failureOf(exit).hint, `notre threads tail ${threadId}`)
        assert.deepStrictEqual(events[0], { type: 'delta', text: 'Partial answer' })
        assert.isFalse(events.some(event => event.type === 'turn_finish'))
      }),
    15_000,
  )
})
