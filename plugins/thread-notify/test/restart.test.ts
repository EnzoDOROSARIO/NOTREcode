import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { goalsComplete, goalsCreate } from '@notrecode/goals/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import type { ModelRequest } from '@notrecode/models/contracts'
import { runsList } from '@notrecode/runs/contracts'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Schedule } from 'effect'
import { agentThread, nextNotice, noticeFeed, noticesOf, prompt, scratch, session, settled } from './harness.ts'

/** Two cold SQLite boots on one home, each with a scripted turn. The first test also loads every built-in plugin,
 * which passed 15 s on a host with several gates (2026-12-24); each wait after the start keeps its own limit of 4 to 6 s. */
const timeout = 45_000

const userText = (request: ModelRequest) => request.messages.flatMap(message => (message.role === 'user' ? [String(message.content)] : [])).join('\n')
const script = (request: ModelRequest) => (userText(request).includes('[thread notice]') ? { text: ['acknowledged'] } : { text: ['parser fixed'] })

/** Stops the notifier for good at one of its steps, as a server killed there does; `reached` says it got that far. */
const stopsAt = (step: 'post' | 'wake', reached: Deferred.Deferred<void>) => {
  const stop = Effect.andThen(Deferred.succeed(reached, undefined), Effect.never)
  const ours = Effect.map(CurrentInvocation, invocation => invocation.participant.id === 'thread-notify')

  return definePlugin({
    id: 'fixture.stops-the-notifier',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(messagesSend).around({
        name: 'stop at the post',
        wrap: next => input => Effect.flatMap(ours, mine => (mine && step === 'post' ? stop : next(input))),
      }),
      contribute(agentRun).around({
        name: 'stop at the wake',
        wrap: next => input => Effect.flatMap(ours, mine => (mine && step === 'wake' ? stop : next(input))),
      }),
    ]),
  })
}

/** The lead's own turns once its wake is over, and the notices it was sent. */
const wokenOnce = (lead: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const wake = yield* kernel
      .invoke(runsList, { threadId: lead, kind: 'agent.turn' })
      .pipe(Effect.repeat({ until: runs => runs.length > 0, schedule: Schedule.spaced('10 millis') }), Effect.timeout('6 seconds'))
    yield* settled(kernel, wake[0]?.runId ?? '')
    assert.lengthOf(yield* noticesOf(kernel, lead), 1, 'the notice is in the thread once')
    assert.lengthOf(yield* kernel.invoke(runsList, { threadId: lead, kind: 'agent.turn' }), 1, 'one turn reads it')
  })

describe('a notice whose server stops in the middle of it', () => {
  for (const step of ['post', 'wake'] as const) {
    it.live(
      `wakes its thread exactly once after the restart when it stopped before the ${step}`,
      () =>
        Effect.gen(function* () {
          const { home } = yield* scratch
          const reached = yield* Deferred.make<void>()
          const { lead, child } = yield* session(
            { home, script, plugins: [stopsAt(step, reached)] },
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const created = yield* kernel.invoke(threadsCreate, { title: 'Lead' })
              const worker = yield* agentThread(kernel, { creator: created.id, title: 'Fix the parser' })
              yield* prompt(kernel, worker.id, 'fix it')
              yield* Deferred.await(reached).pipe(Effect.timeout('6 seconds'))

              return { lead: created.id, child: worker.id }
            }),
          )
          yield* session({ home, script }, wokenOnce(lead))
          // A third start finds nothing left: the next notice is the child's next turn, and only that one.
          yield* session(
            { home, script },
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const feed = yield* noticeFeed(kernel, lead)
              yield* prompt(kernel, child, 'do it again')
              yield* nextNotice(feed)
              assert.lengthOf(yield* noticesOf(kernel, lead), 2)
            }),
          )
        }),
      timeout,
    )
  }

  it.live(
    'finishes a goal notice too, which no replayed turn would tell again',
    () =>
      Effect.gen(function* () {
        const { home } = yield* scratch
        const reached = yield* Deferred.make<void>()
        const lead = yield* session(
          { home, script, plugins: [stopsAt('post', reached)] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const created = yield* kernel.invoke(threadsCreate, { title: 'Lead' })
            const worker = yield* agentThread(kernel, { creator: created.id, title: 'Parser goal' })
            const goal = yield* kernel.invoke(goalsCreate, { threadId: worker.id, objective: 'Ship the parser fix', start: false })
            // The notice is part of the call, which stops with it.
            yield* Effect.forkChild(kernel.invoke(goalsComplete, { id: goal.id, evidence: 'the parser suite passed' }))
            yield* Deferred.await(reached).pipe(Effect.timeout('6 seconds'))

            return created.id
          }),
        )
        yield* session({ home, script }, wokenOnce(lead))
      }),
    timeout,
  )
})
