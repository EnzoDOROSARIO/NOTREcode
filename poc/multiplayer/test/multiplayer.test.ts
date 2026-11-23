import * as NodeWS from '@effect/platform-node/NodeWS'
import { assert, describe, it } from '@effect/vitest'
import { type Participant, WireError, withInvocation } from '@maocode/kernel'
import { Clock, Deferred, Effect, Fiber, Schedule, Schema, Stream } from 'effect'
import { connect } from '../src/client.ts'
import { startInstallation } from '../src/installation.ts'
import { Message, type Message as MessageType, messagesSend, messagesWatch, presenceGet, type WatchEvent } from '../src/messages.ts'

const alice: Participant = { id: 'alice', kind: 'human' }
const bob: Participant = { id: 'bob', kind: 'human' }
const reviewer: Participant = { id: 'agent:reviewer', kind: 'agent' }
const ciHook: Participant = { id: 'webhook:ci', kind: 'webhook', onBehalfOf: alice }

const participants = new Map<string, Participant>([
  ['alice-token', alice],
  ['bob-token', bob],
  ['agent-token', reviewer],
  ['hook-token', ciHook],
])

const thread = 'th-1'

const messagesOf = (event: WatchEvent): ReadonlyArray<MessageType> => (event._tag === 'Snapshot' ? event.messages : [event.message])

const postWebhook = (options: { readonly url: string; readonly token?: string; readonly text: string }) =>
  Effect.promise(() =>
    fetch(`${options.url}/invoke/messages.send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': 'corr-hook', ...(options.token ? { authorization: `Bearer ${options.token}` } : {}) },
      body: JSON.stringify({ thread, text: options.text }),
    }).then(async response => ({ status: response.status, body: await response.text() })),
  )

describe.concurrent('multiplayer installation', () => {
  it.layer(NodeWS.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('humans, an agent and a webhook share one thread; every message carries provenance; agents get a redacted live view', () =>
      Effect.gen(function* () {
        const installation = yield* startInstallation({ participants, agentRuns: [{ thread, agent: reviewer, startedBy: alice, runId: 'run-1' }] })
        const aliceClient = yield* connect({ url: installation.wsUrl, token: 'alice-token' })
        const bobClient = yield* connect({ url: installation.wsUrl, token: 'bob-token' })

        const bobView = yield* bobClient.subscribe(messagesWatch, { thread }).pipe(
          Stream.flatMap(event => Stream.fromIterable(messagesOf(event))),
          Stream.take(4),
          Stream.runCollect,
          Effect.forkScoped,
        )

        const sent = yield* aliceClient.invoke(messagesSend, { thread, text: 'deploy with sk-live123' }, { correlationId: 'corr-alice' })
        assert.deepStrictEqual(sent.author, { id: 'alice', kind: 'human' })
        const hook = yield* postWebhook({ url: installation.url, token: 'hook-token', text: 'CI failed on main' })
        assert.strictEqual(hook.status, 200)
        const hookMessage = Schema.decodeUnknownSync(Schema.fromJsonString(Message))(hook.body)

        const seen = yield* Effect.map(Fiber.join(bobView), messages => [...messages])
        const byText = (text: string) => seen.find(message => message.text === text)
        assert.deepStrictEqual(byText('deploy with sk-live123'), sent, 'humans see the raw text')
        assert.deepStrictEqual(byText('CI failed on main'), hookMessage)
        assert.deepStrictEqual(hookMessage.author, { id: 'webhook:ci', kind: 'webhook' })
        assert.deepStrictEqual(hookMessage.onBehalfOf, { id: 'alice', kind: 'human' })
        assert.strictEqual(hookMessage.correlationId, 'corr-hook')

        const replyToAlice = byText('seen: deploy with [redacted]')
        assert.isDefined(replyToAlice, 'the agent read the redacted view and replied from it')
        assert.deepStrictEqual(replyToAlice?.author, { id: 'agent:reviewer', kind: 'agent' })
        assert.deepStrictEqual(replyToAlice?.onBehalfOf, { id: 'alice', kind: 'human' })
        assert.strictEqual(replyToAlice?.correlationId, 'corr-alice', 'the reply follows the correlation id of what caused it')
        const replyToHook = byText('seen: CI failed on main')
        assert.deepStrictEqual(replyToHook?.onBehalfOf, { id: 'webhook:ci', kind: 'webhook' })
        assert.strictEqual(replyToHook?.correlationId, 'corr-hook')

        // A remote agent over the socket gets the same participant-matched projection, on the snapshot and on live deltas.
        const agentClient = yield* connect({ url: installation.wsUrl, token: 'agent-token' })
        const agentSubscribed = yield* Deferred.make<void>()
        const agentView = yield* agentClient.subscribe(messagesWatch, { thread }).pipe(
          Stream.tap(event => (event._tag === 'Snapshot' ? Deferred.succeed(agentSubscribed, undefined) : Effect.void)),
          Stream.takeUntil(event => event._tag === 'Delta' && event.message.author.kind === 'agent' && event.message.text.startsWith('seen: token')),
          Stream.runCollect,
          Effect.forkScoped,
        )
        yield* Deferred.await(agentSubscribed)
        const bobSecret = yield* bobClient.invoke(messagesSend, { thread, text: 'token sk-bob999 rotated' })
        const agentEvents = yield* Fiber.join(agentView)
        assert.strictEqual(agentEvents[0]?._tag, 'Snapshot')
        assert.isTrue(agentEvents.slice(1).every(event => event._tag === 'Delta'))
        const agentMessages = agentEvents.flatMap(messagesOf)
        assert.isTrue(agentMessages.some(message => message.text === 'deploy with [redacted]'))
        assert.isTrue(agentMessages.some(message => message.text === 'token [redacted] rotated'))
        assert.isFalse(agentMessages.some(message => message.text.includes('sk-')))
        assert.strictEqual(bobSecret.text, 'token sk-bob999 rotated')

        const asAgent = yield* installation.kernel.explain(messagesWatch, { participant: reviewer, scope: {}, correlationId: 'x' })
        const asHuman = yield* installation.kernel.explain(messagesWatch, { participant: bob, scope: {}, correlationId: 'x' })
        assert.include(
          asAgent.steps.map(step => step.contribution),
          'redaction/agents-see-redacted',
        )
        assert.deepStrictEqual(asHuman.skipped, [{ contribution: 'redaction/agents-see-redacted', why: 'participant kind human' }])
      }),
    )

    it.effect('the run continues with no client connected; a reconnecting client gets a catch-up snapshot, then live deltas', () =>
      Effect.gen(function* () {
        const installation = yield* startInstallation({
          participants,
          agentRuns: [{ thread, agent: reviewer, startedBy: alice, runId: 'run-1', progressEvery: 10 }],
        })
        const presence = installation.kernel.invoke(presenceGet, {})
        const waitForPresence = (state: 'attended' | 'unattended') =>
          presence.pipe(
            Effect.filterOrFail(current => current.state === state),
            Effect.retry({ schedule: Schedule.spaced('5 millis'), times: 200 }),
          )
        assert.strictEqual((yield* presence).state, 'unattended')

        const lastSeen = yield* Effect.scoped(
          Effect.gen(function* () {
            const aliceClient = yield* connect({ url: installation.wsUrl, token: 'alice-token' })
            const attended = yield* waitForPresence('attended')
            assert.deepStrictEqual(attended.participants, [{ id: 'alice', kind: 'human' }])
            const seen = yield* aliceClient.subscribe(messagesWatch, { thread }).pipe(
              Stream.flatMap(event => Stream.fromIterable(messagesOf(event))),
              Stream.takeUntil(message => message.text === 'progress 2'),
              Stream.runCollect,
            )
            return seen.at(-1)?.seq ?? 0
          }),
        )
        yield* waitForPresence('unattended')
        const unattendedAt = yield* Clock.currentTimeMillis
        const postedWhileAway = (message: MessageType) => message.at >= unattendedAt
        // Wait for three agent posts made while disconnected; observed in-process, since presence only counts sockets.
        yield* installation.kernel.stream(messagesWatch, { thread, after: lastSeen }).pipe(
          Stream.flatMap(event => Stream.fromIterable(messagesOf(event))),
          Stream.filter(postedWhileAway),
          Stream.take(3),
          Stream.runDrain,
          withInvocation({ participant: alice, scope: {}, correlationId: 'observer' }),
        )
        assert.strictEqual((yield* presence).state, 'unattended', 'nobody reconnected while the agent worked')

        const bobClient = yield* connect({ url: installation.wsUrl, token: 'bob-token' })
        const [catchUp, firstDelta, secondDelta] = yield* bobClient
          .subscribe(messagesWatch, { thread, after: lastSeen })
          .pipe(Stream.take(3), Stream.runCollect)
        assert.strictEqual(catchUp?._tag, 'Snapshot')
        if (catchUp?._tag !== 'Snapshot') return
        const missed = catchUp.messages
        assert.isAtLeast(missed.filter(postedWhileAway).length, 3, 'the agent kept posting while nobody was connected')
        assert.deepStrictEqual(
          missed.map(message => message.seq),
          missed.map((_, index) => lastSeen + 1 + index),
          'catch-up starts right after the last message the client saw, without gaps',
        )
        assert.isTrue(
          missed.every(message => message.author.id === 'agent:reviewer' && message.onBehalfOf?.id === 'alice' && message.correlationId === 'run-1'),
        )
        assert.deepStrictEqual(
          [firstDelta, secondDelta].map(event => (event?._tag === 'Delta' ? event.message.seq : -1)),
          [catchUp.cursor + 1, catchUp.cursor + 2],
          'live deltas continue from the snapshot cursor',
        )
      }),
    )

    it.effect('participants authenticate with a bearer token; unknown tokens are refused on both transports', () =>
      Effect.gen(function* () {
        const installation = yield* startInstallation({ participants })
        const refused = yield* Effect.flip(connect({ url: installation.wsUrl, token: 'nope' }))
        assert.strictEqual(refused.tag, 'Unauthorized')
        const anonymous = yield* postWebhook({ url: installation.url, text: 'hi' })
        assert.strictEqual(anonymous.status, 401)
        const wrongKind = yield* Effect.promise(() =>
          fetch(`${installation.url}/invoke/messages.watch`, {
            method: 'POST',
            headers: { authorization: 'Bearer hook-token' },
            body: JSON.stringify({ thread }),
          }).then(async response => ({ status: response.status, error: Schema.decodeUnknownSync(WireError)(await response.json()) })),
        )
        assert.strictEqual(wrongKind.status, 404)
        assert.strictEqual(wrongKind.error._tag, 'ResolutionError')
        assert.include(wrongKind.error._tag === 'ResolutionError' ? wrongKind.error.message : '', 'use streamEncoded')
        const badInput = yield* Effect.promise(() =>
          fetch(`${installation.url}/invoke/messages.send`, {
            method: 'POST',
            headers: { authorization: 'Bearer hook-token' },
            body: JSON.stringify({ thread: 42 }),
          }),
        )
        assert.strictEqual(badInput.status, 400, 'the kernel decodes the input with the operation Schema')
        // In-process callers use the same operation; provenance comes from the invocation, not the payload.
        const local = yield* installation.kernel
          .invoke(messagesSend, { thread, text: 'from cli' })
          .pipe(withInvocation({ participant: bob, scope: {}, correlationId: 'cli-1' }))
        assert.deepStrictEqual([local.author.id, local.correlationId], ['bob', 'cli-1'])
      }),
    )
  })
})
