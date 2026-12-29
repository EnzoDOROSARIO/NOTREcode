import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { layerStaticTokens, serve } from '@notrecode/transport'
import { connect, type TransportClient } from '@notrecode/transport/client'
import { Effect, PubSub, Schema, Stream } from 'effect'
import { Connection, KernelClient } from '../src/client.ts'
import { followRead, followReads } from '../src/followed-reads.ts'
import { readSettings, readThreadSettings, ValueAnswers } from '../src/setting-reads.ts'

const valuesRead = defineOperation({
  id: 'config.values',
  kind: 'query',
  input: Schema.Struct({ thread: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({ values: Schema.Record(Schema.String, Schema.String) }),
})
const settingSet = defineOperation({ id: 'config.set', kind: 'mutation', input: Schema.Struct({}), output: Schema.String })
const settingChanges = defineOperation({ id: 'config.changes', kind: 'subscription', input: Schema.Struct({}), output: Schema.String })

/** What this server draws: a declared setting per plugin, and one thread's own value over the installation's. */
const installation = new Map([
  ['a', 'value of a'],
  ['b', 'value of b'],
])
const threadValues = new Map([['a', 'thread value of a']])

/** A real kernel and server that notes every `config.values` it runs, with the input it was asked. */
const start = Effect.gen(function* () {
  const asked: Array<Schema.Json> = []
  const written = yield* PubSub.unbounded<string>()
  const plugin = definePlugin({
    id: 'config',
    version: '1.0.0',
    operations: [valuesRead, settingSet, settingChanges],
    setup: Effect.succeed([
      contribute(valuesRead).impl({
        name: 'impl',
        run: input =>
          Effect.sync(() => {
            asked.push(input)

            const values = Object.fromEntries(
              input.thread === undefined ? installation : [...installation].map(([key, value]) => [key, threadValues.get(key) ?? value]),
            )
            return { values }
          }),
      }),
      contribute(settingSet).impl({ name: 'impl', run: () => Effect.succeed('written') }),
      contribute(settingChanges).impl({ name: 'impl', run: () => Stream.fromPubSub(written) }),
    ]),
  })
  const kernel = yield* makeKernel([plugin])
  const server = yield* serve({ expose: ['config.values', 'config.set', 'config.changes'], port: 0 }).pipe(
    Effect.provideService(Kernel, kernel),
    Effect.provide(layerStaticTokens(new Map([['owner-token', { participant: { id: 'owner', kind: 'human' }, scope: { project: 'p1' } }]]))),
  )
  const client = yield* followReads(yield* connect(server.wsUrl, { token: 'owner-token' }))
  yield* followRead({ client, follow: { read: 'config.values', changes: 'config.changes', writes: 'config.' } })

  return { client, asked }
})

/** A view's read through a copy of the page's connection of its own, as the shell hands them out. */
const view = <A, E>(client: TransportClient, read: Effect.Effect<A, E, KernelClient>) =>
  read.pipe(Effect.provideService(KernelClient, Connection.derived({ base: client, derived: { ...client } })))

describe('the settings a page draws', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('views that read at different moments cost one call, and a setting this server lacks costs none', () =>
      Effect.gen(function* () {
        const { client, asked } = yield* start
        const first = readSettings(['a'])
        assert.deepStrictEqual(yield* view(client, first), ['value of a'], 'the view finds its own value')
        assert.deepStrictEqual(asked, [{}], 'one read, asking for no key: every plugin declared what the page draws')
        const second = readSettings(['b'])
        assert.deepStrictEqual(yield* view(client, second), ['value of b'], 'a view that reads later is answered from it')
        yield* view(client, first)
        assert.strictEqual(asked.length, 1, 'no call for a view that reads again')

        // A setting no plugin here declares: no value, and nothing to fail.
        const missing = readSettings(['off'])
        assert.deepStrictEqual(yield* view(client, missing), [undefined], 'a setting this server does not have has no value')
        assert.strictEqual(asked.length, 1, 'and it costs no call')
        assert.deepStrictEqual(yield* view(client, first), ['value of a'], 'the views that read it keep their values')

        yield* client.invoke(settingSet, {})
        yield* view(client, first)
        assert.deepStrictEqual(asked, [{}, {}], 'a write of a setting reads them again, once')
        yield* view(client, second)
        assert.strictEqual(asked.length, 2, 'and the views that follow read the new answer together')
      }),
    )

    it.effect('one thread’s read answers every view of that thread once, with the thread’s value over the installation’s', () =>
      Effect.gen(function* () {
        const { client, asked } = yield* start
        assert.deepStrictEqual(yield* view(client, readThreadSettings('t1', ['a'])), ['thread value of a'])
        assert.deepStrictEqual(yield* view(client, readThreadSettings('t1', ['b'])), ['value of b'])
        assert.deepStrictEqual(asked, [{ thread: 't1' }], 'one call for the thread, however many views ask')
        assert.deepStrictEqual(yield* view(client, readThreadSettings('t2', ['a'])), ['thread value of a'])
        assert.deepStrictEqual(asked, [{ thread: 't1' }, { thread: 't2' }], 'another thread is another read')
      }),
    )
  })

  it.effect('an answer that is not the values’ shape fails the read, so no view draws a default for a setting it never saw', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(ValueAnswers.pick(['a'])({ settings: [{ key: 'a', value: 'x' }] }))
      assert.isTrue(exit._tag === 'Failure', 'a read of the wrong shape fails')
      const failed = yield* Effect.flip(ValueAnswers.pick(['a'])('not an object'))
      assert.strictEqual(failed._tag, 'ValuesUnreadable')
      assert.deepStrictEqual(
        yield* ValueAnswers.pick(['a', 'off'])({ values: { a: 'x' } }),
        ['x', undefined],
        'a right answer still reads, and a missing key is undefined',
      )
    }),
  )
})
