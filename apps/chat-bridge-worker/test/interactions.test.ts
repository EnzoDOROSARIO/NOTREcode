import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { SecureRandom, Signature } from 'effect/crypto'
import { Hex } from 'effect/encoding'
import { interactionAnswer } from '../src/discord.ts'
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

  it.effect('relays an approval button signed with the application key, and refuses the same click signed by another key', () =>
    Effect.gen(function* () {
      const app = yield* keys
      const forger = yield* keys
      const body = JSON.stringify({
        id: 'i-3',
        type: 3,
        token: 't-3',
        guild_id: 'guild-1',
        channel_id: 'thread-1',
        member: { user: { id: 'person-1' } },
        data: { custom_id: 'notre:run:run-1:approve', component_type: 2 },
      })
      const signed = (signature: string) => verifyInteraction({ publicKey: app.publicKey, signature, timestamp, body, nowMs })
      assert.isFalse(yield* signed(yield* forger.sign(body)), 'a click forged with another key never reaches the object')
      assert.isTrue(yield* signed(yield* app.sign(body)))
      const decision = routeInteraction({ body, choices: none })
      assert.deepStrictEqual(decision._tag === 'Relay' ? decision.event : undefined, {
        _tag: 'Component',
        component: { id: 'i-3', customId: 'notre:run:run-1:approve', place: 'thread-1', authorId: 'person-1' },
      })
    }).pipe(Effect.provide(crypto)),
  )
})

describe('interactionAnswer', () => {
  const base = { api: 'https://discord.test/api', applicationId: 'app-1', token: 'tok' }

  it('edits a command’s private placeholder, and answers a refused button privately', () => {
    assert.deepStrictEqual(interactionAnswer({ ...base, kind: 'command', text: 'Next turns use opus.' }), {
      method: 'PATCH',
      url: 'https://discord.test/api/webhooks/app-1/tok/messages/@original',
      body: { content: 'Next turns use opus.' },
    })
    assert.deepStrictEqual(interactionAnswer({ ...base, kind: 'component', text: 'Only listed people answer this.' }), {
      method: 'POST',
      url: 'https://discord.test/api/webhooks/app-1/tok',
      body: { content: 'Only listed people answer this.', flags: 64 },
    })
  })

  it('rewrites the message a settled button sits on and removes its buttons', () => {
    assert.deepStrictEqual(interactionAnswer({ ...base, kind: 'component', update: true, text: '✅ Approved by <@person-1>' }), {
      method: 'PATCH',
      url: 'https://discord.test/api/webhooks/app-1/tok/messages/@original',
      body: { content: '✅ Approved by <@person-1>', components: [], allowed_mentions: { parse: [] } },
    })
  })
})
