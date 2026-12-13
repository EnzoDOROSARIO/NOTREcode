import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { ScriptedTurn } from '@notrecode/models'
import type { ModelRequest } from '@notrecode/models/contracts'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, type Scope } from 'effect'
import { goalsCreate, goalsGet } from '../src/index.ts'
import { goalWhere, session, supervise } from './harness.ts'

const tempHome = Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.makeTempDirectoryScoped({ prefix: 'notrecode-goals-advice-' }))

const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Scope.Scope>) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** Whether a request is the judge's (`decide.ask`), told apart from a round by the question it carries. */
const asksTheJudge = (request: ModelRequest) => request.messages.some(message => message.role === 'user' && message.content.includes('meaningful progress'))

/**
 * A round that says the same thing every time (so each one after the first is idle), and a judge that answers with
 * `verdict`; every request it saw is appended to `requests`.
 */
const spinning =
  (verdict: string, requests: Array<ModelRequest>) =>
  (request: ModelRequest): ScriptedTurn => {
    requests.push(request)
    return asksTheJudge(request) ? { text: [verdict] } : { text: ['still thinking about it'] }
  }

const judgeSaw = (requests: ReadonlyArray<ModelRequest>) => requests.filter(asksTheJudge)

describe('goals stall advice', () => {
  it.live(
    'a judge that sees progress defers the stall by exactly one round, then the goal stalls anyway',
    () =>
      live(
        Effect.gen(function* () {
          const home = yield* tempHome
          const requests: Array<ModelRequest> = []
          yield* session({
            home,
            script: spinning('{"verdict":"pass","reason":"round 3 wrote a file round 2 did not"}', requests),
            goals: { stallAdvice: 'decide', stallRounds: 3 },
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* supervise(kernel)
              const thread = yield* kernel.invoke(threadsCreate, { title: 'spinning with advice' })
              yield* kernel.invoke(goalsCreate, { threadId: thread.id, objective: 'Ship the feature.' })

              const paused = yield* goalWhere(kernel, thread.id, goal => goal.phase === 'paused')
              assert.deepStrictEqual(
                [paused.rounds, paused.idleRounds, paused.reason?.code],
                [5, 4, 'stalled'],
                'rounds 1–4 stalled at the threshold, round 5 stalled past it',
              )
              assert.lengthOf(judgeSaw(requests), 1, 'asked once, on the round that first reached the threshold')

              const { events } = yield* kernel.invoke(goalsGet, { threadId: thread.id })
              const deferred = events.find(event => event.kind === 'idle' && event.detail.includes('deferred'))
              assert.isDefined(deferred, 'the deferred round says the judge moved the stall')
              assert.include(deferred?.detail ?? '', 'round 3 wrote a file round 2 did not')
              assert.deepStrictEqual(
                events.filter(event => event.kind === 'paused').map(event => event.detail.split(':')[0]),
                ['stalled'],
              )
            }),
          })
        }),
      ),
    // Boots the local runtime (SQLite, every built-in) and runs five scripted agent turns plus one judge turn.
    30_000,
  )

  it.live(
    'a judge that abstains (an answer no verdict can be read from) stalls on time',
    () =>
      live(
        Effect.gen(function* () {
          const home = yield* tempHome
          const requests: Array<ModelRequest> = []
          yield* session({
            home,
            script: spinning('not sure, ask me again later', requests),
            goals: { stallAdvice: 'decide', stallRounds: 3 },
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* supervise(kernel)
              const thread = yield* kernel.invoke(threadsCreate, { title: 'spinning without an answer' })
              yield* kernel.invoke(goalsCreate, { threadId: thread.id, objective: 'Ship the feature.' })

              const paused = yield* goalWhere(kernel, thread.id, goal => goal.phase === 'paused')
              assert.deepStrictEqual([paused.rounds, paused.idleRounds, paused.reason?.code], [4, 3, 'stalled'], 'the stall rule alone decided')
              assert.lengthOf(judgeSaw(requests), 1, 'the judge was asked and abstained')
            }),
          })
        }),
      ),
    30_000,
  )

  it.live(
    'with the advice off (the default) no judge is asked and the goal stalls on time',
    () =>
      live(
        Effect.gen(function* () {
          const home = yield* tempHome
          const requests: Array<ModelRequest> = []
          yield* session({
            home,
            script: spinning('{"verdict":"pass","reason":"this would defer the stall if anyone asked"}', requests),
            goals: { stallRounds: 3 },
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* supervise(kernel)
              const thread = yield* kernel.invoke(threadsCreate, { title: 'spinning for free' })
              yield* kernel.invoke(goalsCreate, { threadId: thread.id, objective: 'Ship the feature.' })

              const paused = yield* goalWhere(kernel, thread.id, goal => goal.phase === 'paused')
              assert.deepStrictEqual([paused.rounds, paused.idleRounds, paused.reason?.code], [4, 3, 'stalled'])
              assert.lengthOf(judgeSaw(requests), 0, 'off spends no tokens: decide.ask is never called')
              const { events } = yield* kernel.invoke(goalsGet, { threadId: thread.id })
              assert.isFalse(events.some(event => event.detail.includes('deferred')))
            }),
          })
        }),
      ),
    30_000,
  )

  it.live(
    'a deferred stall never passes the hard cap: the last round blocks on the round limit instead of running another',
    () =>
      live(
        Effect.gen(function* () {
          const home = yield* tempHome
          const requests: Array<ModelRequest> = []
          yield* session({
            home,
            script: spinning('{"verdict":"pass","reason":"there is still something to do"}', requests),
            goals: { stallAdvice: 'decide', stallRounds: 3 },
            use: Effect.gen(function* () {
              const kernel = yield* Kernel
              yield* supervise(kernel)
              const thread = yield* kernel.invoke(threadsCreate, { title: 'spinning at the cap' })
              yield* kernel.invoke(goalsCreate, { threadId: thread.id, objective: 'Ship the feature.', maxRounds: 4 })

              const stopped = yield* goalWhere(kernel, thread.id, goal => goal.phase !== 'active')
              assert.deepStrictEqual([stopped.rounds, stopped.phase, stopped.reason?.code], [4, 'blocked', 'round-limit'], 'the cap decides, not the judge')
              assert.lengthOf(judgeSaw(requests), 1)
            }),
          })
        }),
      ),
    30_000,
  )
})
