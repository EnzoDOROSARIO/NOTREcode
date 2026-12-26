import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsGet, runsList, runsStart } from '@notrecode/runs'
import { drainGateContribution } from '@notrecode/runtime-contracts/serve-restart'
import { configSet } from '@notrecode/config/contracts'
import { type Message, messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Logger, Ref, Result, Schedule, Schema, type Scope } from 'effect'
import { agentRun } from '../src/index.ts'
import { agentQueueAdd, agentQueueList, agentQueueSend } from '../src/queue-contracts.ts'
import { externalRuntime, scratch, session, settled } from './harness.ts'

/**
 * A queued message whose turn was refused (owner 2026-12-23: an agent's mail stayed "Not sent" with `OperationDenied`):
 * the server that handed its port over refuses every new run for a while, so the row waits and sends itself again,
 * posting its message once; a guard's own decision is final and the row says who refused and why.
 */

const model = 'scripted/default'
const [gatePlugin = '', gateName = ''] = drainGateContribution.split('/')

const texts = (messages: ReadonlyArray<Message>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [`${message.author.kind}:${part.text}`] : [])))

const messagesOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 500 }), page => texts(page.messages)))

/** Refuses every `runs.start` while `gate.on`, under the plugin and guard name given, and counts the refusals. */
const refusing = (gate: { on: boolean; refused: number }, by: { readonly plugin: string; readonly name: string }, reason: string) =>
  definePlugin({
    id: by.plugin,
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(runsStart).admit({
        name: by.name,
        guard: () =>
          Effect.sync(() => {
            if (!gate.on) return Verdict.allow
            gate.refused++
            return Verdict.deny(reason)
          }),
      }),
    ]),
  })

const drained = (gate: { on: boolean; refused: number }) => refusing(gate, { plugin: gatePlugin, name: gateName }, 'this server handed its port over')

const rowOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(agentQueueList, { threadId }), found => found.messages[0]))

const often = Schedule.spaced('20 millis')

const decodeTurnInput = Schema.decodeUnknownSync(Schema.Struct({ profile: Schema.optionalKey(Schema.String) }))

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 10_000)

/** A thread that already ran one turn, so a queued message takes the steer path of an ended turn. */
const ranOnce = Effect.gen(function* () {
  const kernel = yield* Kernel
  const thread = yield* kernel.invoke(threadsCreate, { title: 'refused' })
  yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'first' }] })
  yield* settled((yield* kernel.invoke(agentRun, { threadId: thread.id })).runId)

  return thread.id
})

describe('a queued message whose turn was refused', () => {
  for (const ran of [true, false])
    live(`waits while the server hands over, then sends itself once (${ran ? 'after a turn' : 'on a new thread'})`, () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const gate = { on: false, refused: 0 }
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { agents: [{ id: 'default', model }], queue: { retryMillis: [30, 60, 5000, 5000] } },
            plugins: [drained(gate)],
            turns: [...(ran ? [{ text: ['first done'] }] : []), { text: ['mail read'] }, { text: ['behind read'] }],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = ran ? yield* ranOnce : (yield* kernel.invoke(threadsCreate, { title: 'refused' })).id
            gate.on = true
            yield* kernel.invoke(agentQueueAdd, { threadId, text: 'mail' })
            const waiting = yield* rowOf(threadId).pipe(
              Effect.repeat({ schedule: often, until: row => row === undefined || row.retryAt !== null || row.state === 'failed' }),
            )
            assert.strictEqual(waiting?.state, 'queued')
            assert.include(waiting?.error ?? '', 'restarting')
            yield* kernel.invoke(agentQueueAdd, { threadId, text: 'behind' })
            // A second refusal: the wait grew and nothing was posted again.
            yield* Effect.sync(() => gate.refused).pipe(Effect.repeat({ schedule: often, until: refused => refused >= 2 }))
            gate.on = false
            const all = yield* messagesOf(threadId).pipe(Effect.repeat({ schedule: often, until: found => found.includes('agent:behind read') }))
            assert.deepStrictEqual(all, [
              ...(ran ? ['human:first', 'agent:first done'] : []),
              'human:mail',
              'agent:mail read',
              'human:behind',
              'agent:behind read',
            ])
            assert.isUndefined(yield* rowOf(threadId))
          }),
        )
      }),
    )

  live('stops trying after its last wait, says why, and Send now does not post it twice', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const gate = { on: false, refused: 0 }
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model }], queue: { retryMillis: [20, 20] } },
          plugins: [drained(gate)],
          turns: [{ text: ['first done'] }, { text: ['mail read'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* ranOnce
          gate.on = true
          yield* kernel.invoke(agentQueueAdd, { threadId, text: 'mail' })
          const failed = yield* rowOf(threadId).pipe(Effect.repeat({ schedule: often, until: row => row?.state === 'failed' }))
          assert.strictEqual(gate.refused, 3, 'the first send and its two retries')
          assert.include(failed?.error ?? '', 'restarting')
          assert.isNull(failed?.retryAt)
          gate.on = false
          yield* kernel.invoke(agentQueueSend, { threadId, id: failed?.id ?? '' })
          const all = yield* messagesOf(threadId).pipe(Effect.repeat({ schedule: often, until: found => found.includes('agent:mail read') }))
          assert.deepStrictEqual(all, ['human:first', 'agent:first done', 'human:mail', 'agent:mail read'])
        }),
      )
    }),
  )

  live('is not sent again when a guard decided against it, and the row says who refused and why', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const gate = { on: false, refused: 0 }
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model }], queue: { retryMillis: [20, 20] } },
          plugins: [refusing(gate, { plugin: 'budgets', name: 'monthly' }, 'the monthly budget is spent')],
          turns: [{ text: ['first done'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* ranOnce
          gate.on = true
          yield* kernel.invoke(agentQueueAdd, { threadId, text: 'mail' })
          const failed = yield* rowOf(threadId).pipe(Effect.repeat({ schedule: often, until: row => row?.state === 'failed' }))
          assert.strictEqual(failed?.error, 'Refused by budgets/monthly: the monthly budget is spent')
          assert.isNull(failed?.retryAt)
          const again = yield* kernel.invoke(agentQueueSend, { threadId, id: failed?.id ?? '' }).pipe(Effect.result)
          assert.isTrue(Result.isFailure(again) && String(again.failure).includes('the monthly budget is spent'), 'the press says the same')
          assert.strictEqual(gate.refused, 2, 'one send and one press, no retry of its own')
        }),
      )
    }),
  )

  // 2026-12-26: the server's log said "OperationDenied:" and nothing more, 71 times.
  live('leaves a line in the log that names who refused, why and what to do', () =>
    Effect.gen(function* () {
      const line = yield* Deferred.make<string>()
      const logger = Logger.make<unknown, void>(options => {
        const text = [options.message].flat().map(String).join(' ')
        if (text.startsWith('a message queued on an idle thread was not sent')) Deferred.doneUnsafe(line, Effect.succeed(text))
      })
      const dirs = yield* scratch
      const gate = { on: false, refused: 0 }
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model }], queue: { retryMillis: [20, 20] } },
          plugins: [refusing(gate, { plugin: 'budgets', name: 'monthly' }, 'the monthly budget is spent.')],
          turns: [{ text: ['first done'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* ranOnce
          gate.on = true
          yield* kernel.invoke(agentQueueAdd, { threadId, text: 'mail' })
          assert.match(yield* Deferred.await(line).pipe(Effect.timeout('5 seconds')), /: Refused by budgets\/monthly: the monthly budget is spent\. \w/u)
        }),
      ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })))
    }),
  )

  // PR #127: a refused send leaves its message posted; the retry starts the answering turn as the saved agent its last turn ran as.
  live('keeps the saved agent its last turn ran as when the refused message is answered later', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const gates = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>(), followed: yield* Deferred.make<void>() }
      const turns = yield* Ref.make(0)
      const gate = { on: false, refused: 0 }
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          config: true,
          agentLoop: {
            defaultAgent: 'ext',
            agents: [
              { id: 'ext', model: 'ext/unservable' },
              { id: 'scribe', model: 'ext/unservable' },
            ],
            queue: { retryMillis: [300, 300, 300, 5000] },
          },
          plugins: [externalRuntime(gates, turns), drained(gate)],
          turns: [],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'refused saved agent' })
          yield* kernel.invoke(configSet, { key: 'agent-loop.agent', value: 'scribe', scope: 'thread', thread: thread.id })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'first' }] })
          const first = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'ext', profile: 'scribe' })
          yield* Deferred.await(gates.reached)
          yield* Deferred.succeed(gates.release, undefined)
          yield* settled(first.runId)
          gate.on = true
          yield* kernel.invoke(agentQueueAdd, { threadId: thread.id, text: 'mail' })
          yield* Effect.sync(() => gate.refused).pipe(Effect.repeat({ schedule: often, until: refused => refused >= 1 }))
          assert.isAtLeast(gate.refused, 1, 'the first send was refused after it posted the message')
          gate.on = false
          const runs = yield* kernel
            .invoke(runsList, { kind: 'agent.external.ext', threadId: thread.id })
            .pipe(Effect.repeat({ schedule: often, until: found => found.length >= 2 }), Effect.timeout('5 seconds'))
          const second = runs.find(run => run.runId !== first.runId)
          assert.isDefined(second, 'the retry started the turn that answers the posted message')
          yield* settled(second?.runId ?? '')
          const input = (yield* kernel.invoke(runsGet, { runId: second?.runId ?? '' })).input
          assert.strictEqual(decodeTurnInput(input).profile, 'scribe')
        }),
      )
    }),
  )
})
