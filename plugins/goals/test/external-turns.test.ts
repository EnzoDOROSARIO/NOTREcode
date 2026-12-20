import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runKind, runsStart, runsWatch } from '@notrecode/runs'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Exit, Fiber, FileSystem, Option, Schema, type Scope, Stream } from 'effect'
import { type Goal, GoalRules, goalsComplete, goalsContinue, goalsCreate, goalsGet, goalsWatch } from '../src/index.ts'
import { goalWhere, session, supervise } from './harness.ts'

/**
 * S1 of `plans/work/goals-bind-cli-runtime.md`: a thread a CLI runtime drives journals its turns as
 * `agent.external.<agent>` runs, so a goal that only counted `agent.turn` runs never advanced a round while the
 * thread worked. A CLI turn is a goal turn; the background work a warm session keeps (`…background`) is not.
 */

const tempHome = Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.makeTempDirectoryScoped({ prefix: 'notrecode-goals-cli-' }))

const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Scope.Scope>) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/**
 * An external CLI runtime as `agent-runtimes` registers one: it owns its turn kind `agent.external.<agent>` and the
 * `<kind>.background` work a warm session keeps after its turn settled. `gate`, when given, holds a turn open, so a goal
 * asked to continue while it runs has to wait for it.
 */
const externalRuntime = (gate?: Deferred.Deferred<void>) =>
  definePlugin({
    id: 'goals-test-cli-runtime',
    version: '0.0.0',
    setup: Effect.succeed(
      ['agent.external.test', 'agent.external.test.background'].flatMap(kind =>
        runKind({
          kind,
          description: `A fixture CLI run of kind ${kind}.`,
          input: Schema.Struct({}),
          output: Schema.Struct({}),
          startOperation: null,
          run: () => (gate === undefined ? Effect.succeed({}) : Deferred.await(gate).pipe(Effect.as({}))),
        }),
      ),
    ),
  })

/** One CLI turn of `threadId`, driven to its end the way the runtime does: `runs.start`, then the body completes. */
const cliTurn = (kernel: KernelShape, threadId: string, kind: string = 'agent.external.test') => kernel.invoke(runsStart, { kind, input: {}, threadId })

/** Waits for a run to reach this lifecycle state: the run's own feed replays what it journaled, then follows it live. */
const runWhere = (kernel: KernelShape, runId: string, state: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(event => event.event._tag === 'Lifecycle' && event.event.state === state),
    Stream.runHead,
  )

/** The goal of `threadId` once it counted a round, as the goal's own change feed reports it. */
const countedRound = (kernel: KernelShape, threadId: string) => goalWhere(kernel, threadId, (goal: Goal) => goal.rounds >= 1)

describe('a CLI runtime’s turn is a goal turn', () => {
  it.live(
    'a goal created with start:false reaches round 1, with a round event, when an agent.external.test turn of its thread ends',
    () =>
      live(
        Effect.gen(function* () {
          const home = yield* tempHome
          yield* session({
            home,
            script: () => ({ text: ['worked'] }),
            plugins: [externalRuntime()],
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* supervise(kernel)
              const thread = yield* kernel.invoke(threadsCreate, { title: 'cli turn' })
              const goal = yield* kernel.invoke(goalsCreate, { threadId: thread.id, objective: 'Ship the CLI runtime.', start: false })
              assert.strictEqual(goal.rounds, 0, 'a goal created with start:false waits for its thread’s first turn')

              const counted = yield* Effect.forkScoped(countedRound(kernel, thread.id))
              yield* cliTurn(kernel, thread.id)
              const advanced = yield* Fiber.join(counted)
              assert.strictEqual(advanced.rounds, 1, 'the turn the CLI ran is the goal’s first round')
              assert.strictEqual(advanced.id, goal.id)

              const { events } = yield* kernel.invoke(goalsGet, { id: goal.id })
              assert.include(
                events.map(event => event.kind),
                'round',
              )
              yield* kernel.invoke(goalsComplete, { id: goal.id, evidence: 'the CLI turn ended and the goal counted it' })
            }),
          })
        }),
      ),
    30_000,
  )

  it.live(
    'a turn end while an agent.external.test turn of the thread still runs starts no round: the goal waits for it',
    () =>
      live(
        Effect.gen(function* () {
          const home = yield* tempHome
          const gate = yield* Deferred.make<void>()
          yield* session({
            home,
            script: () => ({ text: ['worked'] }),
            plugins: [externalRuntime(gate)],
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* supervise(kernel)
              const thread = yield* kernel.invoke(threadsCreate, { title: 'cli running' })
              const goal = yield* kernel.invoke(goalsCreate, { threadId: thread.id, objective: 'Ship the CLI runtime.', start: false })

              const started = yield* Effect.forkScoped(
                kernel.invoke(runsStart, { kind: 'agent.external.test', input: {}, threadId: thread.id, runId: 'cli-turn' }),
              )
              yield* runWhere(kernel, 'cli-turn', 'running')

              const outcome = yield* kernel.invoke(goalsContinue, { goalId: goal.id, runId: null, state: 'completed' })
              assert.strictEqual(outcome.action, 'none', 'a CLI turn still running is a turn the goal waits for')
              assert.include(outcome.note, 'cli-turn')
              assert.include(outcome.note, 'is running')
              assert.strictEqual(outcome.round, 0)

              yield* Deferred.succeed(gate, undefined)
              assert.isTrue(Exit.isSuccess(yield* Fiber.await(started)), 'the held turn completes once it is released')
            }),
          })
        }),
      ),
    30_000,
  )

  it.live(
    'a CLI session’s background work is not a goal turn',
    () =>
      live(
        Effect.gen(function* () {
          const home = yield* tempHome
          yield* session({
            home,
            script: () => ({ text: ['worked'] }),
            plugins: [externalRuntime()],
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* supervise(kernel)
              assert.isTrue(GoalRules.isTurnKind('agent.turn'), 'the agent loop’s own turn')
              assert.isTrue(GoalRules.isTurnKind('agent.external.claude-code'), 'a CLI runtime’s turn')
              assert.isFalse(GoalRules.isTurnKind('agent.external.claude-code.background'), 'the background work of a warm session')
              assert.isFalse(GoalRules.isTurnKind('checks.run'), 'a run that is not a turn at all')

              const thread = yield* kernel.invoke(threadsCreate, { title: 'cli background' })
              const goal = yield* kernel.invoke(goalsCreate, { threadId: thread.id, objective: 'Ship the CLI runtime.', start: false })
              const counted = yield* Effect.forkScoped(countedRound(kernel, thread.id))

              yield* cliTurn(kernel, thread.id, 'agent.external.test.background')
              // The window rules out a round from the background run; the turn kind below proves the source is live on
              // this thread, so what stayed at round 0 was the kind, not a source that never ran.
              const none = yield* Fiber.join(counted).pipe(Effect.timeoutOption('1 second'))
              assert.isTrue(Option.isNone(none), 'a background run of the thread ending starts no round')

              const { events } = yield* kernel.invoke(goalsGet, { id: goal.id })
              assert.notInclude(
                events.map(event => event.kind),
                'round',
              )

              yield* cliTurn(kernel, thread.id)
              const advanced = yield* Fiber.join(counted).pipe(Effect.timeoutOption('10 seconds'))
              assert.isTrue(Option.isSome(advanced), 'the same thread’s turn kind does continue the goal')
              if (Option.isSome(advanced)) assert.isAtLeast(advanced.value.rounds, 1)
            }),
          })
        }),
      ),
    30_000,
  )
})
