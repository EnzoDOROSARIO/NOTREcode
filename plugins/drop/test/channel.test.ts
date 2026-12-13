import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Ref, Schema } from 'effect'
import { dropAudit, dropChannelDeliver, DropFailure, dropList, dropSend } from '../src/contracts.ts'
import { claude, dropKernel, dropServices, root, rowsIn } from './harness.ts'

/**
 * A `channel` target: a transport another plugin delivers (Taildrop, for one) through `drop.channel.deliver`, keyed by
 * the channel's name. Drop authorizes, bounds, records and audits; it never names the transport.
 */
const send = (kernel: KernelShape, who: Invocation, input: typeof dropSend.input.Type) => kernel.invoke(dropSend, input).pipe(withInvocation(who))

const decodeFailure = Schema.decodeUnknownOption(DropFailure)

const refusalOf = <A>(effect: Effect.Effect<A, unknown>) =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(effect)

    const decoded = decodeFailure(failure)
    return decoded._tag === 'Some' ? decoded.value : yield* Effect.die(`expected a DropFailure, got ${String(failure)}`)
  })

const target = { kind: 'channel', channel: 'pigeon', address: 'box-b' } as const

/** A channel plugin that keeps what it was handed, so a test proves the payload reached it and nothing else did. */
const pigeon = (delivered: Ref.Ref<ReadonlyArray<typeof dropChannelDeliver.input.Type>>) =>
  definePlugin({
    id: 'pigeon',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(dropChannelDeliver).impl({
        name: 'pigeon',
        match: { keys: ['pigeon'] },
        run: input =>
          Effect.as(
            Ref.update(delivered, all => [...all, input]),
            {},
          ),
      }),
    ]),
  })

describe('drop › channel targets', () => {
  it.effect('a channel send with no plugin delivering it fails `invalid` with the enable-a-plugin hint and stores nothing', () =>
    Effect.gen(function* () {
      const kernel = yield* dropKernel()
      const failure = yield* refusalOf(send(kernel, root, { target, payload: { kind: 'text', text: 'hello' } }))
      assert.strictEqual(failure.reason, 'invalid')
      assert.include(failure.hint, 'notre plugins list')
      assert.lengthOf(yield* rowsIn('drops'), 0)
    }).pipe(Effect.provide(dropServices())),
  )

  it.effect('a contributed `drop.channel.deliver` impl gets the text and the row is `delivered`', () =>
    Effect.gen(function* () {
      const delivered = yield* Ref.make<ReadonlyArray<typeof dropChannelDeliver.input.Type>>([])
      const kernel = yield* dropKernel({ extra: [pigeon(delivered)] })
      const sent = yield* send(kernel, root, { target, payload: { kind: 'text', text: 'meet at 9' } })
      assert.deepInclude(sent.drop, { from: 'root', to: 'channel:pigeon:box-b', kind: 'text', status: 'delivered' })
      assert.deepStrictEqual(yield* Ref.get(delivered), [
        { channel: 'pigeon', address: 'box-b', id: sent.drop.id, payload: { kind: 'text', text: 'meet at 9' } },
      ])
      const outbox = yield* kernel.invoke(dropList, { box: 'outbox' }).pipe(withInvocation(root))
      assert.deepStrictEqual(
        outbox.drops.map(drop => [drop.to, drop.status]),
        [['channel:pigeon:box-b', 'delivered']],
      )
      assert.notInclude(JSON.stringify(yield* rowsIn('drops')), 'meet at 9', 'the channel carried the text; the row keeps none')
      const audit = yield* kernel.invoke(dropAudit, {}).pipe(withInvocation(root))
      assert.sameMembers(
        audit.events.map(event => `${event.event}:${event.targetKind}`),
        ['sent:channel', 'delivered:channel'],
      )
    }).pipe(Effect.provide(dropServices())),
  )

  it.effect('a secret or an agent caller to a channel is refused', () =>
    Effect.gen(function* () {
      const delivered = yield* Ref.make<ReadonlyArray<typeof dropChannelDeliver.input.Type>>([])
      const kernel = yield* dropKernel({ extra: [pigeon(delivered)] })
      const secret = yield* refusalOf(send(kernel, root, { target, payload: { kind: 'secret', ref: 'secret:API_KEY' } }))
      assert.strictEqual(secret.reason, 'invalid')
      const agent = yield* refusalOf(send(kernel, claude, { target, payload: { kind: 'text', text: 'hi' } }))
      assert.strictEqual(agent.reason, 'agent-refused')
      assert.deepStrictEqual(yield* Ref.get(delivered), [])
      assert.lengthOf(yield* rowsIn('drops'), 0)
    }).pipe(Effect.provide(dropServices())),
  )
})
