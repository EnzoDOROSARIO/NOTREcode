import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { SecureRandom, Signature } from 'effect/crypto'
import { Hex } from 'effect/encoding'
import { replayWindowSeconds, routeInteraction, verifyInteraction } from '../src/interactions.ts'

const crypto = Signature.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))
const utf8 = new TextEncoder()
const nowMs = 1_700_000_000_000
const timestamp = String(nowMs / 1_000)

const keys = Effect.gen(function* () {
  const signature = yield* Signature.Signature
  const pair = yield* signature.generateKeyPair(Signature.ed25519)
  const raw = yield* Signature.toBytes(pair.publicKey)
  const sign = (body: string, at = timestamp) => Effect.map(signature.sign(pair.privateKey, utf8.encode(`${at}${body}`)), Hex.encode)
  return { publicKey: Hex.encode(raw), sign }
})

const command = (name: string, value: string, type = 2) =>
  JSON.stringify({
    id: 'interaction-1',
    type,
    token: 'token-1',
    guild_id: 'guild-1',
    channel_id: 'thread-1',
    member: { user: { id: 'person-1' } },
    data: { name, options: [{ name, type: 3, value, focused: type === 4 }] },
  })

describe('verifyInteraction', () => {
  it.effect('accepts Discord’s signature and refuses a changed body, a foreign key or a stale timestamp', () =>
    Effect.gen(function* () {
      const app = yield* keys
      const other = yield* keys
      const body = command('model', 'opus')
      const signature = yield* app.sign(body)
      const check = (overrides: Partial<Parameters<typeof verifyInteraction>[0]>) =>
        verifyInteraction({ publicKey: app.publicKey, signature, timestamp, body, nowMs, ...overrides })
      assert.isTrue(yield* check({}))
      assert.isFalse(yield* check({ body: command('model', 'haiku') }))
      assert.isFalse(yield* check({ publicKey: other.publicKey }))
      assert.isFalse(yield* check({ signature: null }))
      // Signed correctly, but captured long ago: a replay outside the window.
      const old = String(nowMs / 1_000 - replayWindowSeconds - 1)
      assert.isFalse(yield* check({ timestamp: old, signature: yield* app.sign(body, old) }))
    }).pipe(Effect.provide(crypto)),
  )
})

describe('routeInteraction', () => {
  const none = () => []

  it('answers PING with PONG', () => {
    assert.deepStrictEqual(routeInteraction({ body: JSON.stringify({ id: 'p', type: 1 }), choices: none }), { _tag: 'Reply', status: 200, body: { type: 1 } })
  })

  it('acknowledges a route command privately and relays it as the chat-bridge command', () => {
    const decision = routeInteraction({ body: command('effort', 'high'), choices: none })
    assert.strictEqual(decision._tag, 'Relay')
    if (decision._tag !== 'Relay') return
    assert.deepStrictEqual(decision.ack, { type: 5, data: { flags: 64 } })
    assert.strictEqual(decision.token, 'token-1')
    assert.deepStrictEqual(decision.event, {
      _tag: 'Command',
      command: { id: 'interaction-1', kind: 'run', name: 'effort', value: 'high', place: 'thread-1', authorId: 'person-1' },
    })
  })

  it('answers autocomplete from the choices the server published, filtered by what is typed', () => {
    const decision = routeInteraction({
      body: command('model', 'op', 4),
      choices: name => (name === 'model' ? ['claude-opus', 'gpt-sol', 'deepseek-flash'] : []),
    })
    assert.deepStrictEqual(decision, { _tag: 'Reply', status: 200, body: { type: 8, data: { choices: [{ name: 'claude-opus', value: 'claude-opus' }] } } })
  })

  it('refuses an unknown command privately, and relays a button press with a deferred update', () => {
    const unknown = routeInteraction({ body: command('ask', 'hello'), choices: none })
    assert.strictEqual(unknown._tag, 'Reply')
    const button = routeInteraction({
      body: JSON.stringify({ id: 'i-2', type: 3, token: 't', channel_id: 'thread-1', member: { user: { id: 'person-1' } }, data: { custom_id: 'run:abc' } }),
      choices: none,
    })
    assert.strictEqual(button._tag, 'Relay')
    if (button._tag !== 'Relay') return
    assert.deepStrictEqual(button.ack, { type: 6 })
    assert.deepStrictEqual(button.event, { _tag: 'Component', component: { id: 'i-2', customId: 'run:abc', place: 'thread-1', authorId: 'person-1' } })
  })

  it('refuses a body that is not an interaction', () => {
    assert.strictEqual(routeInteraction({ body: 'nope', choices: none })._tag, 'Reply')
  })
})
