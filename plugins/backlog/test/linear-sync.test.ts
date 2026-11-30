import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, Redacted, type Scope } from 'effect'
import { backlogGet, backlogList, backlogMove, backlogSync, backlogTrackerPush, type TrackerSource } from '../src/contracts.ts'
import { fakeLinear } from './fake-linear.ts'
import { scratch, session } from './harness.ts'

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)), 20_000) // boots the local runtime

const source: TrackerSource = { id: 'lin', kind: 'linear', team: 'ENG', token: 'secret:LINEAR', endpoint: 'https://linear.test/graphql' }

describe('linear sync', () => {
  live('imports team issues with the token resolved server-side, and pushes a done move as the completed state', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const linear = fakeLinear()
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          backlog: { sources: [source], http: linear.layer, resolveSecret: ref => Effect.succeed(Redacted.make(`token-for-${ref}`)) },
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const [first] = yield* kernel.invoke(backlogSync, {})
          assert.isNull(first?.error ?? null)
          assert.deepStrictEqual(first?.started, [], 'without autoStart no run is started')
          const [item] = (yield* kernel.invoke(backlogList, {})).items
          assert.strictEqual(item?.external?.key, 'ENG-7')
          assert.deepStrictEqual(item?.tags, ['perf'])
          assert.strictEqual(linear.received[0]?.authorization, 'token-for-secret:LINEAR', 'the resolved token goes to the endpoint only')
          assert.deepStrictEqual(linear.received[0]?.variables, { team: 'ENG' })

          yield* kernel.invoke(backlogMove, { id: item?.id ?? '', status: 'done' })
          const [second] = yield* kernel.invoke(backlogSync, {})
          assert.deepStrictEqual(
            second?.pushed.map(push => push.change),
            ['close'],
          )
          const update = linear.received.find(entry => entry.query.startsWith('mutation Update'))
          assert.deepStrictEqual(update?.variables, { id: 'uuid-7', stateId: 's-done' })
          assert.lengthOf((yield* kernel.invoke(backlogSync, {}))[0]?.flagged ?? [], 0, 'the tracker now agrees')
        }),
      )
    }),
  )

  live('a state change Linear rejects fails with a recovery hint, records no push and leaves the external state alone', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const linear = fakeLinear({ update: 'rejected' })
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          backlog: { sources: [source], http: linear.layer, resolveSecret: ref => Effect.succeed(Redacted.make(`token-for-${ref}`)) },
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const [first] = yield* kernel.invoke(backlogSync, {})
          assert.isNull(first?.error ?? null)
          const [item] = (yield* kernel.invoke(backlogList, {})).items
          yield* kernel.invoke(backlogMove, { id: item?.id ?? '', status: 'done' })
          const [second] = yield* kernel.invoke(backlogSync, {})
          assert.include(second?.error ?? '', 'rejected the state change', 'a refused mutation is an error, not a push')
          assert.deepStrictEqual(second?.pushed, [], 'a refused mutation records no push')
          const external = (yield* kernel.invoke(backlogGet, { id: item?.id ?? '' })).item.external
          assert.strictEqual(external?.state, 'open', 'the item still says what Linear holds')
          assert.lengthOf(
            linear.received.filter(entry => entry.query.startsWith('mutation Update')),
            1,
            'one refused attempt, not a retry loop',
          )
          // The operation itself carries the recovery path; the sync report keeps only the failure's first line.
          const refused = yield* kernel
            .invoke(backlogTrackerPush, { source, key: 'ENG-7', change: { _tag: 'SetState', state: 'closed', comment: null } })
            .pipe(Effect.result)
          assert.strictEqual(refused._tag, 'Failure')
          assert.strictEqual(refused._tag === 'Failure' ? refused.failure._tag : '?', 'TrackerFailure')
          assert.include(refused._tag === 'Failure' ? refused.failure.hint : '', 'backlog.sync again', 'the failure names how to recover')
        }),
      )
    }),
  )

  live('without a secret resolver the sync reports how to fix it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const linear = fakeLinear()
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, backlog: { sources: [source], http: linear.layer } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const [report] = yield* kernel.invoke(backlogSync, {})
          assert.include(report?.error ?? '', 'no secret resolver')
          assert.lengthOf(linear.received, 0, 'nothing is sent without a token')
        }),
      )
    }),
  )
})
