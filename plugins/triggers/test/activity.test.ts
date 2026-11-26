import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { activityPlugin } from '@maocode/activity'
import { activityList } from '@maocode/activity/contracts'
import { contribute, CurrentInvocation, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { node } from '@maocode/storage-sqlite/node'
import { Clock, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { hmacHex, macLayer, triggersCreate, triggersPlugin, triggersWebhook } from '../src/index.ts'

/** A fresh SQLite file per test, from a temp directory the scope removes. */
const database = Layer.unwrap(
  Effect.map(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      return path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-activity-triggers-' }), 'maocode.sqlite')
    }).pipe(Effect.provide(NodeServices.layer)),
    filename => node({ filename }),
  ),
)

/** What a fire's action ran: the one side effect the harness needs, so `fired` means the action really succeeded. */
const fixtureRecord = defineOperation({
  id: 'fixture.record',
  kind: 'mutation',
  description: 'Records its input. Runs only when the user asked.',
  input: Schema.Struct({ note: Schema.Json }),
  output: Schema.Struct({ note: Schema.Json }),
})

const fixturePlugin = definePlugin({
  id: 'activity-triggers-fixture',
  version: '1.0.0',
  operations: [fixtureRecord],
  setup: Effect.succeed([contribute(fixtureRecord).impl({ name: 'record', run: input => Effect.succeed(input) })]),
})

const secretValue = 'whsec-test-value'

/** The trigger plugin, its fixture and the timeline narrowed to the one kind this chunk owns. */
const plugins = [
  fixturePlugin,
  triggersPlugin({
    resolveSecret: ref => (ref === 'secret:HOOK' ? Effect.succeed(secretValue) : Effect.fail(`${ref} is not set`)),
    // A day, so moving the test clock two hours keeps the harness timers out of the way.
    reconcileInterval: '1 day',
    restartDelay: '1 day',
  }),
  activityPlugin({ kinds: ['trigger'] }),
]

/** A trigger definition acts as whoever created it. */
const asAlice = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, CurrentInvocation, { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'test:alice' })

const byId = <A extends { readonly id: string }>(entries: ReadonlyArray<A>, id: string) => entries.find(entry => entry.id === id)

describe('activity.list over triggers', () => {
  it.effect(
    'one entry per fire: an error when it was rejected, info when it fired, and `mao triggers history --id` as the way in',
    () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel(plugins)
        const trigger = yield* asAlice(
          kernel.invoke(triggersCreate, {
            name: 'deploy hook',
            source: { type: 'webhook', config: { preset: 'generic', secret: 'secret:HOOK' } },
            action: { _tag: 'Invoke', operation: 'fixture.record', input: { note: '{{event.summary}}' } },
          }),
        )
        const sign = (timestamp: number, payload: string) => Effect.provide(hmacHex(secretValue, `${timestamp}.${payload}`), macLayer)
        const deliver = (headers: Readonly<Record<string, string>>, body: string) => kernel.invoke(triggersWebhook, { id: trigger.id, headers, body })

        const body = JSON.stringify({ summary: 'deploy finished' })
        const now = yield* Clock.currentTimeMillis
        const fired = yield* deliver(
          { 'X-Maocode-Timestamp': String(now), 'X-Maocode-Signature': `sha256=${yield* sign(now, body)}`, 'X-Maocode-Delivery': 'd-1' },
          body,
        )
        assert.strictEqual(fired.fire?.outcome, 'fired')
        yield* TestClock.adjust('1 second')
        // A forged signature is a fire that did not happen, and the loudest thing the kind lists.
        const forgedAt = yield* Clock.currentTimeMillis
        const rejected = yield* deliver(
          {
            'X-Maocode-Timestamp': String(forgedAt),
            'X-Maocode-Signature': `sha256=${yield* sign(forgedAt, '{"summary":"evil"}')}`,
            'X-Maocode-Delivery': 'd-2',
          },
          body,
        )
        assert.strictEqual(rejected.fire?.outcome, 'rejected')

        const listed = yield* kernel.invoke(activityList, {})
        const firedId = `trigger:${fired.fire?.id ?? ''}`
        const rejectedId = `trigger:${rejected.fire?.id ?? ''}`
        assert.deepStrictEqual(listed.kinds, [{ kind: 'trigger', state: 'ok', count: 2, message: null }])
        assert.deepStrictEqual(
          listed.entries.map(entry => entry.id),
          [rejectedId, firedId],
          'newest first, and each fire is one entry',
        )
        assert.deepInclude(byId(listed.entries, firedId), {
          kind: 'trigger',
          level: 'info',
          title: 'deploy hook fired',
          inspect: `mao triggers history --id ${trigger.id}`,
          thread: null,
          project: null,
        })
        const loud = byId(listed.entries, rejectedId)
        assert.deepInclude(loud, { level: 'error', title: 'deploy hook rejected', inspect: `mao triggers history --id ${trigger.id}` })
        assert.isString(loud?.detail, 'the reason a fire did not happen is the detail')
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    // It boots a SQLite trigger store and verifies real HMAC signatures.
    15_000,
  )

  it.effect(
    'since drops a fire older than the window',
    () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel(plugins)
        const trigger = yield* asAlice(
          kernel.invoke(triggersCreate, {
            name: 'deploy hook',
            source: { type: 'webhook', config: { preset: 'generic', secret: 'secret:HOOK' } },
            action: { _tag: 'Invoke', operation: 'fixture.record', input: { note: '{{event.summary}}' } },
          }),
        )
        const deliverOnce = (delivery: string) =>
          Effect.gen(function* () {
            const body = JSON.stringify({ summary: 'deploy finished' })
            const now = yield* Clock.currentTimeMillis
            const signature = yield* Effect.provide(hmacHex(secretValue, `${now}.${body}`), macLayer)
            return yield* kernel.invoke(triggersWebhook, {
              id: trigger.id,
              headers: { 'X-Maocode-Timestamp': String(now), 'X-Maocode-Signature': `sha256=${signature}`, 'X-Maocode-Delivery': delivery },
              body,
            })
          })

        const old = yield* deliverOnce('d-1')
        yield* TestClock.adjust('2 hours')
        const fresh = yield* deliverOnce('d-2')
        assert.strictEqual(old.fire?.outcome, 'fired')
        assert.strictEqual(fresh.fire?.outcome, 'fired')

        assert.deepStrictEqual(
          (yield* kernel.invoke(activityList, { since: '1h' })).entries.map(entry => entry.id),
          [`trigger:${fresh.fire?.id ?? ''}`],
        )
        assert.deepStrictEqual(
          (yield* kernel.invoke(activityList, {})).entries.map(entry => entry.id),
          [`trigger:${fresh.fire?.id ?? ''}`, `trigger:${old.fire?.id ?? ''}`],
        )
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
    15_000,
  )
})
