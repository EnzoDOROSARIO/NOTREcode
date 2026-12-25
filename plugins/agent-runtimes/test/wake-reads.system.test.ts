import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentRun, agentSteer } from '@notrecode/agent-loop'
import { ExternalTurnInput } from '@notrecode/agent-runtime-contracts/turn'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsGet, runsList, runsRecover, runsStart } from '@notrecode/runs'
import { RunStates } from '@notrecode/runs/contracts'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Schema, type Scope } from 'effect'
import { ClaudeSessions } from '../src/claude-session.ts'
import { KeeperTurns } from '../src/keeper/turns.ts'
import { messagesOf, session } from './harness.ts'
import { countOf, eventually, turnHome, turnsOf } from './turn-home.ts'

/**
 * What a wake reads of its thread, and that no message is lost for it. A wake keeps the prompt range of the turn that armed
 * it; 741 of 1,896 turns were wakes and walked 60 % of the messages turns walked, all answered long ago (2026-12-25).
 */
const kind = 'agent.external.claude-code'

/** A read of the thread from a point on, whole pages (the turn's own reads), not the short looks from its end. */
const pageOfARange = 500

const wakesOf = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runs = yield* kernel.invoke(runsList, { kind, threadId, limit: 50 })

    return runs.filter(run => run.runId.startsWith('wake-'))
  })

const inputOf = (runId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const run = yield* kernel.invoke(runsGet, { runId })

    return Schema.decodeUnknownSync(ExternalTurnInput)(run.input)
  })

const say = (thread: string, text: string) => Effect.flatMap(Kernel, kernel => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }))

/** Runs a turn for what waits on the thread, and answers its input. */
const answered = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const run = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
    assert.strictEqual(run.state, 'completed')

    return yield* inputOf(run.runId)
  })

const newestSeq = (threadId: string) => Effect.map(messagesOf(threadId), messages => messages.at(-1)?.seq ?? 0)

/** The wake that reads the session now, once this server drives it. */
const readingWake = (threadId: string) =>
  Effect.gen(function* () {
    const wakes = yield* eventually('a wake reads the session', wakesOf(threadId), runs => runs.some(run => ClaudeSessions.turnOf(run.runId) !== undefined))

    return wakes.find(run => ClaudeSessions.turnOf(run.runId) !== undefined)?.runId ?? ''
  })

const settled = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* eventually('every run of the thread ended', kernel.invoke(runsList, { threadId, limit: 50 }), runs =>
      runs.every(run => RunStates.isTerminal(run.state)),
    )
  })

/** A home (`turnHome`) where every read of a range of the thread is noted. */
const scene = Effect.gen(function* () {
  const home = yield* turnHome
  const reads: Array<number> = []
  const noted = definePlugin({
    id: 'test-notes-reads',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(messagesList).around({
        name: 'noted',
        band: 'innermost',
        wrap: next => input => {
          if (input.order !== 'desc' && input.limit === pageOfARange && input.cursor !== undefined) reads.push(input.cursor)
          return next(input)
        },
      }),
    ]),
  })

  return { reads, noted, ...home }
})

/** A thread whose task runs on behind three more turns, so the wake's own range starts far behind it. */
const threadWithTask = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = (yield* kernel.invoke(threadsCreate, { title: 'a wake' })).id
    yield* say(thread, text)
    yield* answered(thread)
    for (const between of ['between one', 'between two', 'between three']) {
      yield* say(thread, between)
      yield* answered(thread)
    }

    return thread
  })

const onServer = (name: string, test: Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  // Real CLIs under real keepers, and up to two servers: 40 s, as in claude-live.system.test.ts.
  it.live(name, () => test.pipe(Effect.scoped, Effect.provide(NodeServices.layer)), 40_000)

describe('a wake on a long thread', () => {
  onServer(
    'reads from where it started, and what nobody was woken for is answered by the next turn, once',
    Effect.gen(function* () {
      const { reads, noted, options, endTask, endSecondTask, report, read } = yield* scene
      yield* session(
        { ...options, plugins: [noted] },
        Effect.gen(function* () {
          const thread = yield* threadWithTask('start BACKGROUND2 tasks')
          const lastTurn = yield* newestSeq(thread)
          const earlier = (yield* turnsOf(thread)).map(run => run.runId)
          // Posted without waking anyone: after the last turn ended, before the wake started.
          const before = yield* say(thread, 'left BEFORE the wake')
          reads.length = 0
          yield* endTask
          const wake = yield* readingWake(thread)
          const during = yield* say(thread, 'left DURING the wake')
          yield* report
          yield* eventually('the first report is posted', messagesOf(thread), messages => countOf(messages, 'noted the background result') === 1)
          // The second task ends once the turn for the two messages is over: a report printed while a turn starts is not
          // this test's subject.
          yield* eventually('the turn for the two messages ended', turnsOf(thread), runs =>
            runs.some(run => !run.runId.startsWith('wake-') && !earlier.includes(run.runId) && RunStates.isTerminal(run.state)),
          )
          yield* endSecondTask
          yield* eventually('the second report is posted', messagesOf(thread), messages => countOf(messages, 'noted the second background result') === 1)
          yield* settled(thread)

          // Nobody was woken for the two messages: once the wake ended, the check for unread messages started a turn for them.
          const followed = (yield* turnsOf(thread)).filter(run => !run.runId.startsWith('wake-') && !earlier.includes(run.runId))
          assert.lengthOf(followed, 1, 'one turn answers both')
          const next = yield* inputOf(followed[0]?.runId ?? '')
          assert.isBelow(next.after, before.seq, 'it starts from the last prompt that was read, not from the wake')
          assert.isAtLeast(next.through, during.seq)

          const input = yield* inputOf(wake)
          assert.isBelow(input.after, lastTurn, 'the wake still names the prompt of the turn that armed it')
          assert.isAbove(reads.length, 0, 'the wakes read their thread')
          assert.deepStrictEqual(
            reads.filter(after => after < lastTurn && after !== next.after),
            [],
            'and nothing of the turns before them',
          )

          const last = yield* say(thread, 'the next question')
          yield* answered(thread)
          const messages = yield* messagesOf(thread)
          for (const text of ['left BEFORE the wake', 'left DURING the wake', 'the next question'])
            assert.strictEqual(countOf(messages, `echo: ${text}`), 1, text)
          const sent = yield* read
          assert.deepStrictEqual(sent.slice(-3), [before.id, during.id, last.id], 'each reached the CLI, in order')
          assert.lengthOf(sent, new Set(sent).size, 'and none twice')
        }),
      )
    }),
  )

  onServer(
    'a message steered in between the start it noted and its first read reaches the agent once',
    Effect.gen(function* () {
      const { noted, options, endTask, report, read } = yield* scene
      const claimed = yield* Deferred.make<string>()
      const go = yield* Deferred.make<void>()
      const held = definePlugin({
        id: 'test-holds-wake',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(runsStart).around({
            name: 'held',
            wrap: next => input =>
              input.runId?.startsWith('wake-') !== true || input.deferDrive === true
                ? next(input)
                : Effect.andThen(Effect.andThen(Deferred.succeed(claimed, input.runId), Deferred.await(go)), next(input)),
          }),
        ]),
      })
      yield* session(
        { ...options, plugins: [noted, held] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* threadWithTask('start a BACKGROUND task')
          const newest = yield* newestSeq(thread)
          yield* endTask
          const wake = yield* Deferred.await(claimed).pipe(Effect.timeout('20 seconds'))
          assert.strictEqual((yield* inputOf(wake)).wake?.from, newest, 'the wake noted where it started')
          yield* kernel.invoke(agentSteer, { runId: wake, text: 'STEERED at its start' })
          yield* Deferred.succeed(go, undefined)
          yield* report
          yield* eventually('the steered message is answered', messagesOf(thread), messages => countOf(messages, 'echo: STEERED at its start') > 0)
          yield* eventually('the report is posted', messagesOf(thread), messages => countOf(messages, 'noted the background result') > 0)
          yield* settled(thread)
          const messages = yield* messagesOf(thread)
          assert.strictEqual(countOf(messages, 'echo: STEERED at its start'), 1)
          assert.strictEqual(countOf(messages, 'noted the background result'), 1)
          const sent = yield* read
          assert.lengthOf(sent, 5, 'four turns and the steered message')
          assert.lengthOf(new Set(sent), 5)
        }),
      )
    }),
  )

  onServer(
    'a wake a restart cut goes on from the same start, and posts nothing twice',
    Effect.gen(function* () {
      const { reads, noted, options, endTask, report, read } = yield* scene
      const cut = yield* session(
        { ...options, plugins: [noted] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* threadWithTask('start a BACKGROUND task')
          const newest = yield* newestSeq(thread)
          yield* endTask
          const wake = yield* readingWake(thread)
          yield* kernel.invoke(agentSteer, { runId: wake, text: 'STEERED before the restart' })
          yield* eventually('the steered message is answered', messagesOf(thread), messages => countOf(messages, 'echo: STEERED before the restart') === 1)
          assert.include(KeeperTurns.handOver(), wake, 'the server leaves the wake to the next one')

          return { thread, wake, newest }
        }),
      )
      reads.length = 0
      yield* session(
        { ...options, plugins: [noted] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          // More was said since: a start worked out again would be a later one.
          yield* say(cut.thread, 'said after the restart')
          yield* Effect.forkChild(kernel.invoke(runsRecover, {}))
          yield* eventually('the wake is read again', readingWake(cut.thread), wake => wake === cut.wake)
          yield* report
          yield* eventually('the report is posted', messagesOf(cut.thread), messages => countOf(messages, 'noted the background result') > 0)
          yield* settled(cut.thread)
          assert.strictEqual((yield* inputOf(cut.wake)).wake?.from, cut.newest, 'its start is the one it noted first')
          assert.include(reads, cut.newest, 'and the one it reads from')
          yield* say(cut.thread, 'the next question')
          yield* answered(cut.thread)
          const messages = yield* messagesOf(cut.thread)
          for (const text of ['echo: STEERED before the restart', 'noted the background result', 'echo: said after the restart', 'echo: the next question'])
            assert.strictEqual(countOf(messages, text), 1, text)
          const sent = yield* read
          assert.lengthOf(sent, new Set(sent).size, 'no message reached the CLI twice')
        }),
      )
    }),
  )

  onServer(
    'a wake stored without its start reads the range of its turn, as before',
    Effect.gen(function* () {
      const { reads, noted, options, endTask, report } = yield* scene
      /** The claim as the build before this one wrote it. */
      const earlier = definePlugin({
        id: 'test-earlier-build',
        version: '1.0.0',
        setup: Effect.succeed([
          contribute(runsStart).around({
            name: 'earlier',
            wrap: next => input => {
              const turn = Schema.decodeUnknownOption(ExternalTurnInput)(input.input)
              if (input.deferDrive !== true || turn._tag === 'None' || turn.value.wake === undefined) return next(input)
              const { from: _, ...wake } = turn.value.wake
              return next({ ...input, input: Schema.encodeSync(ExternalTurnInput)({ ...turn.value, wake }) })
            },
          }),
        ]),
      })
      yield* session(
        { ...options, plugins: [noted, earlier] },
        Effect.gen(function* () {
          const thread = yield* threadWithTask('start a BACKGROUND task')
          reads.length = 0
          yield* endTask
          const wake = yield* readingWake(thread)
          yield* report
          yield* eventually('the report is posted', messagesOf(thread), messages => countOf(messages, 'noted the background result') === 1)
          yield* settled(thread)
          const input = yield* inputOf(wake)
          assert.isUndefined(input.wake?.from)
          assert.include(reads, input.after)
        }),
      )
    }),
  )
})
