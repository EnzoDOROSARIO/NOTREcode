import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { OperationDenied } from '@notrecode/kernel/errors'
import { CallerOwner, CallerSession, CurrentInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema, Stream } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { CallerClaims } from '../src/caller-claim.ts'
import { connect } from '../src/client.ts'
import { type Authenticated, layerStaticTokens, serve } from '../src/index.ts'

/**
 * A command run from an agent's shell holds the owner's token. The agent it names is who its calls run as, with none of
 * what the person alone has; a claim that does not hold is refused, because ignoring it would run the call as the person.
 */

const Seen = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  behalf: Schema.NullOr(Schema.String),
  thread: Schema.NullOr(Schema.String),
  owner: Schema.Boolean,
  session: Schema.Boolean,
})

const whoami = defineOperation({ id: 'fixture.whoami', kind: 'query', input: Schema.Struct({}), output: Seen })
const watch = defineOperation({ id: 'fixture.watch', kind: 'stream', fanout: true, input: Schema.Struct({}), output: Seen })
const reveal = defineOperation({
  id: 'fixture.reveal',
  kind: 'query',
  ownerOnly: true,
  input: Schema.Struct({}),
  output: Schema.Struct({ value: Schema.String }),
})

const seen = Effect.gen(function* () {
  const { participant, scope } = yield* CurrentInvocation
  const owner = yield* CallerOwner
  const session = yield* CallerSession

  return {
    id: participant.id,
    kind: participant.kind,
    behalf: participant.onBehalfOf?.id ?? null,
    thread: scope.thread ?? null,
    owner,
    session: session !== undefined,
  }
})

const plugin = definePlugin({
  id: 'caller-claim-fixture',
  version: '1.0.0',
  operations: [whoami, watch, reveal],
  setup: Effect.succeed([
    contribute(whoami).impl({ name: 'impl', run: () => seen }),
    contribute(watch).impl({ name: 'impl', run: () => Stream.fromEffect(seen) }),
    contribute(reveal).impl({ name: 'impl', run: () => Effect.succeed({ value: 'hunter2' }) }),
  ]),
})

const owner: Authenticated = { participant: { id: 'owner', kind: 'human' }, scope: {}, owner: true }
const held: Authenticated = { participant: { id: 'owner', kind: 'human' }, scope: { thread: 'held' }, owner: true }
const device: Authenticated = { participant: { id: 'phone', kind: 'human' }, scope: {}, granted: new Set(['fixture.whoami']) }
const tokens = new Map([
  ['owner-token', owner],
  ['held-token', held],
  ['device-token', device],
])

const Refusal = Schema.fromJsonString(Schema.Struct({ _tag: Schema.String, reason: Schema.String }))

const serving = Effect.gen(function* () {
  const kernel = yield* makeKernel([plugin])
  const server = yield* serve({ expose: ['fixture.whoami', 'fixture.watch', 'fixture.reveal'] }).pipe(
    Effect.provideService(Kernel, kernel),
    Effect.provide(layerStaticTokens(tokens)),
  )
  const http = yield* HttpClient.HttpClient
  const post = (address: string, token = 'owner-token') =>
    http.execute(HttpClientRequest.post(address).pipe(HttpClientRequest.setHeader('authorization', `Bearer ${token}`), HttpClientRequest.bodyJsonUnsafe({})))
  const invokeUrl = (operation: string) => `${server.wsUrl.replace(/^ws/u, 'http').replace(/\/$/u, '')}/invoke/${operation}`
  const refused = (address: string, token?: string) =>
    Effect.gen(function* () {
      const response = yield* post(address, token)
      assert.strictEqual(response.status, 403)
      const { reason } = yield* Schema.decodeUnknownEffect(Refusal)(yield* response.text)

      return reason
    })
  const answered = (address: string, token?: string) =>
    Effect.flatMap(post(address, token), response => Effect.flatMap(response.json, Schema.decodeUnknownEffect(Seen)))
  return { server, invokeUrl, refused, answered }
})

const agent = { agent: 'agent:executor', thread: 't1' }
const asAgent = { id: 'agent:executor', kind: 'agent', behalf: 'owner', thread: 't1', owner: false, session: false }

describe("a call from an agent's shell with the owner's token", () => {
  it.layer(NodeHttpClient.layerUndici, { excludeTestServices: true })(it => {
    it.effect('runs as the agent it names, without the owner flag or a session, and never reaches an owner-only operation', () =>
      Effect.gen(function* () {
        const { invokeUrl, refused, answered } = yield* serving
        const person = yield* answered(invokeUrl('fixture.whoami'))
        assert.deepStrictEqual(person, { id: 'owner', kind: 'human', behalf: null, thread: null, owner: true, session: true })
        assert.deepStrictEqual(yield* answered(CallerClaims.at(invokeUrl('fixture.whoami'), agent)), asAgent)
        assert.include(yield* refused(CallerClaims.at(invokeUrl('fixture.reveal'), agent)), 'only the owner in person')
      }),
    )

    it.effect('is refused when the claim does not hold, never answered as the person', () =>
      Effect.gen(function* () {
        const { invokeUrl, refused, answered } = yield* serving
        const url = invokeUrl('fixture.whoami')
        assert.include(yield* refused(`${url}?caller=nobody`), 'does not decode')
        assert.include(yield* refused(`${url}?caller=`), 'does not decode')
        assert.include(yield* refused(`${CallerClaims.at(url, agent)}&caller=${encodeURIComponent(JSON.stringify(agent))}`), 'does not decode')
        assert.include(yield* refused(CallerClaims.at(url, { agent: 'owner' })), "owner's own name")
        // A paired device is not the owner: naming an agent must not lend it that agent's standing.
        assert.include(yield* refused(CallerClaims.at(url, agent), 'device-token'), "only the owner's token")
        // A token held to one thread stays there.
        assert.include(yield* refused(CallerClaims.at(url, agent), 'held-token'), 'another thread')
        assert.strictEqual((yield* answered(CallerClaims.at(url, { agent: 'agent:executor', thread: 'held' }), 'held-token')).thread, 'held')
        // A made-up agent and thread are still an agent: nothing the person alone has.
        const madeUp = yield* answered(CallerClaims.at(url, { agent: 'agent:made-up', thread: 'nowhere' }))
        assert.deepStrictEqual([madeUp.kind, madeUp.owner, madeUp.session], ['agent', false, false])
        assert.include(yield* refused(CallerClaims.at(invokeUrl('fixture.reveal'), { agent: 'agent:made-up', thread: 'nowhere' })), 'only the owner in person')
      }),
    )
  })

  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('runs as the agent over a socket too, calls and streams, and a claim that does not hold ends the connection', () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([plugin])
        const server = yield* serve({ expose: ['fixture.whoami', 'fixture.watch', 'fixture.reveal'] }).pipe(
          Effect.provideService(Kernel, kernel),
          Effect.provide(layerStaticTokens(tokens)),
        )
        const person = yield* connect(server.wsUrl, { token: 'owner-token' })
        const claimed = yield* connect(CallerClaims.at(server.wsUrl, agent), { token: 'owner-token' })
        assert.strictEqual(claimed.participant.id, 'agent:executor')
        assert.deepStrictEqual(yield* claimed.invoke(whoami, {}), asAgent)
        // The stream's run is shared between equal callers: the owner's and the agent's are not.
        const both = yield* Effect.all([Stream.runCollect(person.stream(watch, {})), Stream.runCollect(claimed.stream(watch, {}))], { concurrency: 2 })
        assert.deepStrictEqual(
          both.map(each => [...each].map(({ id, owner }) => ({ id, owner }))),
          [[{ id: 'owner', owner: true }], [{ id: 'agent:executor', owner: false }]],
        )
        const denied = yield* Effect.flip(claimed.invoke(reveal, {}))
        assert.instanceOf(denied, OperationDenied)
        assert.include(denied.reason, 'only the owner in person')
        const refused = yield* Effect.flip(connect(CallerClaims.at(server.wsUrl, agent), { token: 'device-token' }))
        assert.include(JSON.stringify(refused), "only the owner's token")
      }),
    )
  })
})
