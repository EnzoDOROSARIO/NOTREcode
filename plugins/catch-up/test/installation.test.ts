import { assert, describe, it } from '@effect/vitest'
import { catchUpPlugin } from '@notrecode/catch-up'
import { catchUpInstallation } from '@notrecode/catch-up/contracts'
import { changesOf, InstallationFacts } from '@notrecode/catch-up/installation'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { temporaryDatabase } from '@notrecode/kernel-test/database'
import { human } from '@notrecode/kernel-test/invocation'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, Ref, Schema } from 'effect'

/**
 * `catchUp.installation` over peers that answer, change and fail: the second check says only what changed, and a source
 * that does not answer is unknown, never "nothing changed" and never "gone".
 */

const database = temporaryDatabase('catch-up-installation.db')
const alice = withInvocation(human('alice'))
const bob = withInvocation(human('bob'))

class Down extends Schema.TaggedError<Down>()('Down', { message: Schema.String }) {}
const peer = <const Id extends string>(id: Id) =>
  defineOperation({ id, kind: 'query', description: 'A peer the check reads.', input: Schema.Json, output: Schema.Json, error: Down })

const peers = {
  main: peer('landing.main'),
  queue: peer('landing.queue'),
  history: peer('landing.history'),
  targets: peer('host.targets'),
  metrics: peer('host.metrics'),
  accounts: peer('accounts.list'),
  asks: peer('workstream.asks.list'),
}

const account = (percent: number) => [
  { account: { id: 'claude-a' }, quota: { state: 'known', exhausted: percent === 0 }, left: { session: { percent }, week: { percent: 80 } } },
]

const setup = Effect.gen(function* () {
  const session = yield* Ref.make(60)
  const down = yield* Ref.make(false)
  const peersPlugin = definePlugin({
    id: 'peers',
    version: '1.0.0',
    operations: Object.values(peers),
    setup: Effect.succeed([
      contribute(peers.main).impl({ name: 'main', run: () => Effect.succeed({ sha: '8f3a2c1d9e0f1234', status: 'green', reds: [] }) }),
      contribute(peers.queue).impl({ name: 'queue', run: () => Effect.succeed([{ bookmark: 'l-old', status: 'pushed', lander: null }]) }),
      contribute(peers.history).impl({ name: 'history', run: () => Effect.succeed({ rows: [] }) }),
      contribute(peers.targets).impl({ name: 'targets', run: () => Effect.succeed({ targets: [{ _tag: 'Local', name: 'laptop' }] }) }),
      contribute(peers.metrics).impl({
        name: 'metrics',
        run: () => Effect.succeed({ host: { cores: 10 }, load: { five: 5 }, disk: { availableBytes: 200_000_000_000 } }),
      }),
      contribute(peers.accounts).impl({
        name: 'accounts',
        run: () =>
          Effect.gen(function* () {
            if (yield* Ref.get(down)) return yield* Effect.fail(new Down({ message: 'the account store is closed' }))

            return account(yield* Ref.get(session))
          }),
      }),
      contribute(peers.asks).impl({ name: 'asks', run: () => Effect.succeed({ rows: [] }) }),
    ]),
  })
  const kernel = yield* makeKernelWithBus([threadsPlugin, peersPlugin, catchUpPlugin()])

  return { session, down, check: (full?: boolean) => kernel.invoke(catchUpInstallation, full === undefined ? {} : { full }) }
})

describe('catchUp.installation', () => {
  it.effect('lists everything once, then one line while nothing changed', () =>
    Effect.gen(function* () {
      const { session, check } = yield* setup
      const first = yield* check().pipe(alice)
      assert.strictEqual(first.state, 'first')
      assert.deepStrictEqual(first.unknown, [])
      assert.deepStrictEqual(first.now, [
        { source: 'main', text: 'main 8f3a2c1d9e0f is green' },
        { source: 'landing', text: 'nothing landing, 0 waiting' },
        { source: 'machines', text: 'laptop: load fine (5.0 on 10 cores), free disk fine (200 GB)' },
        { source: 'accounts', text: 'claude-a: session 60% left, week 80% left' },
      ])
      // The same level with another number is not news.
      yield* Ref.set(session, 55)
      const second = yield* check().pipe(alice)
      assert.deepStrictEqual([second.state, second.changes, second.now], ['unchanged', [], []])
      assert.strictEqual((yield* check().pipe(bob)).state, 'first', 'another caller has its own last check')
      assert.strictEqual((yield* check(true).pipe(alice)).now.length, 4)
    }).pipe(Effect.provide(database)),
  )

  it.effect('a source that fails is unknown, and what it said before is compared once it answers again', () =>
    Effect.gen(function* () {
      const { session, down, check } = yield* setup
      yield* check().pipe(alice)
      yield* Ref.set(down, true)
      const blind = yield* check().pipe(alice)
      assert.strictEqual(blind.state, 'incomplete')
      assert.deepStrictEqual(blind.changes, [])
      assert.deepStrictEqual(blind.unknown, [{ source: 'accounts', reason: 'the account store is closed' }])
      yield* Ref.set(down, false)
      yield* Ref.set(session, 0)
      const back = yield* check().pipe(alice)
      assert.strictEqual(back.state, 'changed')
      assert.deepStrictEqual(back.changes, [
        { source: 'accounts', text: 'claude-a: quota spent', before: 'claude-a: session 60% left, week 80% left' },
      ])
    }).pipe(Effect.provide(database)),
  )
})

describe('installation facts', () => {
  it('a landing is news once and is never gone, an agent that ended is', () => {
    const landing = InstallationFacts.landings([
      { n: 7, at: '2026-12-24 00:14:46', bookmark: 'l-beta', verdict: 'refused', sha: null, firstRed: 'a.test.ts > b' },
    ])
    const agent = InstallationFacts.agents([{ threadId: 't1', title: 'Fix the queue', current: 'waiting', waitingOn: 'a wake', unreadMail: 2 }])
    const quiet = () => false
    assert.deepStrictEqual(changesOf([], [...landing, ...agent], quiet), [
      { source: 'landing', text: 'l-beta refused: a.test.ts > b', before: null },
      { source: 'agents', text: 'Fix the queue: waiting on a wake, 2 unread messages', before: null },
    ])
    assert.deepStrictEqual(changesOf([...landing, ...agent], [], quiet), [
      { source: 'agents', text: 'no longer listed', before: 'Fix the queue: waiting on a wake, 2 unread messages' },
    ])
  })

  it('a main nobody checked whole is unknown, not green', () => {
    const [fact] = InstallationFacts.main({ sha: '8f3a2c1d9e0f1234', status: 'unknown', reds: [] })
    assert.strictEqual(fact?.text, 'main 8f3a2c1d9e0f is not fully checked yet: red or green is unknown')
  })
})
