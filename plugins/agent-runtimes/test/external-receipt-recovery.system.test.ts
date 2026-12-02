import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop'
import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { usageReport } from '@maocode/observability'
import { runsGet, runsList, runsPause, runsRecord, runsResume, runsWatch } from '@maocode/runs'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Duration, Effect, Fiber, Option, Ref, Schedule, Schema, Stream, type Scope } from 'effect'
import { ExternalTurnOutput } from '../src/index.ts'
import { messagesOf, scratch, session, textOf, type Scratch, type SessionOptions } from './harness.ts'

/**
 * The volatile half of a turn — the session the CLI opened, how many tools it called, the failure it reported — is
 * committed only if the turn journals it beside the process outcome: `activity` answers a replay from the journal and
 * never re-runs the effect, so the refs it filled the first time are empty the second. These cases stop a drive at the
 * two boundaries a lost worker leaves behind, restart the installation on the same home, and read the run back.
 *
 * Nothing here doubles the engine: the runs plugin, SQLite, the protocol and the fake Vibe CLI are the real ones. A stop
 * is a real stop of the drive (a pause at its next boundary, an interrupted fiber), never a simulated one.
 */
const timeout = 30_000

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

/** One installation lifetime on `dirs.home`: a fresh kernel, SQLite connection and plugin generation. */
const lifetime = <A, E>(dirs: Scratch, mode: 'vibe' | 'vibe-hang', plugins: NonNullable<SessionOptions['plugins']>, use: Effect.Effect<A, E, Kernel>) =>
  session({ ...dirs, mode, plugins }, use)

const post = (threadId: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] }))

/** The run's own event feed, up to its first terminal state, then its detail: no case sleeps on a timer. */
const settled = (runId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.stream(runsWatch, { runId }).pipe(
      Stream.filter(event => event.event._tag === 'Lifecycle' && ['completed', 'failed', 'cancelled'].includes(event.event.state)),
      Stream.runHead,
      Effect.andThen(kernel.invoke(runsGet, { runId })),
    ),
  )

const detailOf = (runId: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(runsGet, { runId }))

/** Waits for the thread to show a line the CLI itself wrote: proof the process ran, without a sleep. */
const untilThreadShows = (threadId: string, needle: string) =>
  messagesOf(threadId).pipe(Effect.repeat({ until: messages => textOf(messages).includes(needle), schedule: Schedule.spaced('20 millis') }), Effect.map(textOf))

const outputOf = (detail: { readonly output: typeof Schema.Json.Type }) =>
  Option.getOrThrowWith(Schema.decodeUnknownOption(ExternalTurnOutput)(detail.output), () => new Error('the turn run carries no output'))

const countOf = (text: string, needle: string) => text.split(needle).length - 1

describe.concurrent('an external turn recovers a committed receipt without rerunning its CLI', () => {
  live('a stop between the CLI and its settle replays the receipt: the same session, the same tool count, one CLI', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      // The stop: the first line the CLI posts pauses the run, and a pause applies at the next activity boundary — the one
      // between the committed `external` step and `settle`.
      const fired = yield* Ref.make(false)
      const pauseAtSettle = definePlugin({
        id: 'fixture-pause-at-settle',
        version: '1.0.0',
        operations: [],
        setup: Effect.succeed([
          contribute(messagesSend).finalize({
            name: 'pause-at-settle',
            map: (output, input) =>
              Effect.gen(function* () {
                const text = input.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join('\n')
                // Only the turn's own CLI lines, and only once: a second pause would outlive the run it parked.
                if (!text.startsWith('prompt:') || (yield* Ref.getAndSet(fired, true))) return output
                const kernel = yield* Kernel
                const running = yield* kernel.invoke(runsList, { states: ['running'], kind: 'agent.external.vibe' }).pipe(Effect.orElseSucceed(() => []))
                // A pause that cannot be recorded must not fail the post it rode in on: this is the fixture's lever, not
                // the operation's contract.
                yield* Effect.forEach(running, run => kernel.invoke(runsPause, { runId: run.runId }).pipe(Effect.ignore), { discard: true })
                return output
              }),
          }),
        ]),
      })
      const plugins = [pauseAtSettle]

      const parked = yield* lifetime(
        dirs,
        'vibe',
        plugins,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'receipt replay' })
          yield* post(thread.id, 'read the readme')
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'vibe', wait: true })
          return { threadId: thread.id, runId: run.runId, state: run.state }
        }),
      )
      assert.strictEqual(parked.state, 'paused', 'the pause landed at the boundary after the CLI committed, not before it')

      // A second lifetime holds the same run and the same journal: the body replays every committed step.
      const replayed = yield* lifetime(
        dirs,
        'vibe',
        plugins,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const resumed = yield* Effect.timeoutOption(kernel.invoke(runsResume, { runId: parked.runId }), Duration.seconds(15))
          assert.isTrue(Option.isSome(resumed), 'runs.resume drives the parked run from its journal')
          const done = yield* settled(parked.runId)
          const usage = yield* kernel.invoke(usageReport, { groupBy: 'thread' })
          const record = yield* kernel.invoke(runsRecord, { runId: parked.runId })
          return { done, usage, record, messages: yield* messagesOf(parked.threadId) }
        }),
      )
      assert.strictEqual(replayed.done.state, 'completed', replayed.done.reason ?? '')
      // The turn's own result, read from the receipt it committed: the CLI's session, and the one tool it called.
      assert.deepInclude(outputOf(replayed.done), { sessionId: 'vibe-sess-1', toolCalls: 1, exitCode: 0 })
      const text = textOf(replayed.messages)
      assert.strictEqual(countOf(text, 'prompt:read the readme'), 1, 'the replayed turn started no second CLI')
      assert.strictEqual(countOf(text, 'done'), 1, 'the CLI answered once')
      // One usage row: the report is read by the activity that ran, never again by the one that replays it.
      assert.deepInclude(
        replayed.usage.groups.find(group => group.key === parked.threadId),
        { calls: 1, inputTokens: 100, outputTokens: 20 },
      )
      // The dispatch was journaled before the CLI started, beside the receipt it belongs to.
      assert.include(
        replayed.record.entries.map(entry => entry.name),
        'external-intent',
      )
    }),
  )

  live('a drive lost after its dispatch reports the uncertainty instead of starting a second CLI', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const runId = crypto.randomUUID()

      const crashed = yield* lifetime(
        dirs,
        'vibe-hang',
        [],
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'lost dispatch' })
          yield* post(thread.id, 'read the readme')
          const drive = yield* Effect.forkChild(kernel.invoke(agentRun, { threadId: thread.id, agent: 'vibe', wait: true, runId }))
          // The CLI printed its own line: the dispatch exists and the `external` step is in flight, uncommitted.
          yield* untilThreadShows(thread.id, 'working')
          const record = yield* kernel.invoke(runsRecord, { runId })
          yield* Fiber.interrupt(drive)
          return { threadId: thread.id, record, detail: yield* detailOf(runId) }
        }),
      )
      // The intent outlived the drive; the step it belongs to never committed.
      assert.include(
        crashed.record.entries.map(entry => entry.name),
        'external-intent',
      )
      assert.notInclude(
        crashed.detail.activities.map(activity => activity.name),
        'external',
      )

      const restarted = yield* lifetime(
        dirs,
        'vibe-hang',
        [],
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const resumed = yield* Effect.timeoutOption(kernel.invoke(runsResume, { runId }), Duration.seconds(15))
          assert.isTrue(Option.isSome(resumed), 'the run a lost drive left is resumed, not dispatched again')
          const done = yield* detailOf(runId)
          const usage = yield* kernel.invoke(usageReport, { groupBy: 'thread' })
          return { done, usage, messages: yield* messagesOf(crashed.threadId) }
        }),
      )
      assert.strictEqual(restarted.done.state, 'failed')
      const reason = restarted.done.reason ?? ''
      // Typed uncertainty with the way out: the turn names its dispatch, says a CLI may have run, and never claims it did not.
      assert.include(reason, 'was dispatched')
      assert.include(reason, 'agent.run')
      assert.include(reason, 'freshSession')
      assert.strictEqual(countOf(textOf(restarted.messages), 'working'), 1, 'the resumed turn started no second CLI')
      assert.lengthOf(restarted.usage.groups, 0, 'a killed CLI recorded no usage')
    }),
  )
})
