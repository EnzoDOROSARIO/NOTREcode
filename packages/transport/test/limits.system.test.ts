import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { InvalidInput, OperationDenied } from '@notrecode/kernel/errors'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Deferred, Effect, Fiber, Layer, Ref } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { Socket } from 'effect/socket'
import { connect } from '../src/client.ts'
import { type Authenticated, layerStaticTokens, serve } from '../src/index.ts'
import { decodeServerFrame, encodeClientFrame } from '../src/protocol.ts'
import { hang, logAppend, makeFixtures, whoami } from './fixtures.ts'

const alice: Authenticated = { participant: { id: 'alice', kind: 'human' }, scope: {} }
const tokens = new Map([['alice-token', alice]])
const expose = ['test.whoami', 'test.hang', 'log.append']

const maxFrameBytes = 2_048

const start = (limits: { readonly maxFrameBytes?: number; readonly maxInFlight?: number }) =>
  Effect.gen(function* () {
    const fixtures = yield* makeFixtures
    const kernel = yield* makeKernel([fixtures.plugin])
    const server = yield* serve({ expose, ...limits }).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(tokens)))

    return { ...fixtures, server }
  })

describe('transport connection limits', () => {
  it.layer(Layer.mergeAll(NodeSocket.layerWebSocketConstructor, FetchHttpClient.layer), { excludeTestServices: true })(it => {
    it.effect('an oversized request is refused with a hint: by the client before sending, and by the server from any sender', () =>
      Effect.gen(function* () {
        const installation = yield* start({ maxFrameBytes })
        const client = yield* connect(installation.server.wsUrl, { token: 'alice-token' })
        const big = 'x'.repeat(maxFrameBytes * 2)
        const local = yield* Effect.flip(client.invoke(logAppend, { text: big }))
        assert.instanceOf(local, InvalidInput)
        assert.strictEqual(local instanceof InvalidInput ? local.by : undefined, 'client')
        assert.include(local instanceof InvalidInput ? local.hint : '', 'server.maxFrameBytes')
        assert.strictEqual((yield* client.invoke(logAppend, { text: 'small' })).text, 'small', 'the connection stays usable')

        // A client that ignores the advertised limit: the server answers the request by id, without running it.
        const answer = yield* Effect.gen(function* () {
          const socket = yield* Socket.makeWebSocket(installation.server.wsUrl)
          const pull = yield* Socket.readerString(socket)
          const writer = yield* socket.writer
          yield* writer.write(encodeClientFrame({ _tag: 'Hello', token: 'alice-token', protocol: { min: 2, max: 2 } }))
          const [welcome] = yield* pull
          const decoded = yield* decodeServerFrame(welcome)
          assert.deepStrictEqual(decoded._tag === 'Welcome' ? decoded.limits : undefined, { maxFrameBytes, maxInFlight: 256 })
          yield* writer.write(encodeClientFrame({ _tag: 'Invoke', id: 'big"1', operation: logAppend.id, input: { text: big } }))
          const [reply] = yield* pull
          return yield* decodeServerFrame(reply)
        }).pipe(Effect.scoped)
        assert.strictEqual(answer._tag, 'Failure')
        const error = answer._tag === 'Failure' ? answer.error : undefined
        assert.deepInclude(error, { _tag: 'InvalidInput', operationId: 'log.append', by: 'transport' })
        assert.strictEqual(answer._tag === 'Failure' ? answer.id : undefined, 'big"1', 'the escaped id is answered as sent')

        const http = yield* HttpClient.HttpClient
        const response = yield* http.execute(
          HttpClientRequest.post(`${installation.server.url}/invoke/log.append`).pipe(
            HttpClientRequest.bodyText(JSON.stringify({ text: big }), 'application/json'),
            HttpClientRequest.setHeader('authorization', 'Bearer alice-token'),
          ),
        )
        assert.strictEqual(response.status, 400)
        assert.include(JSON.stringify(yield* response.json), 'server.maxFrameBytes')
      }),
    )

    it.effect('by default a frame carries the largest attachment the artifact store keeps (20 MiB, sent as base64)', () =>
      Effect.gen(function* () {
        const installation = yield* start({})
        const limits = yield* Effect.gen(function* () {
          const socket = yield* Socket.makeWebSocket(installation.server.wsUrl)
          const pull = yield* Socket.readerString(socket)
          const writer = yield* socket.writer
          yield* writer.write(encodeClientFrame({ _tag: 'Hello', token: 'alice-token', protocol: { min: 2, max: 2 } }))
          const [welcome] = yield* pull
          const decoded = yield* decodeServerFrame(welcome)

          return decoded._tag === 'Welcome' ? decoded.limits : undefined
        }).pipe(Effect.scoped)
        const largestAttachment = Math.ceil((20 * 1024 * 1024) / 3) * 4
        assert.isAtLeast(limits?.maxFrameBytes ?? 0, largestAttachment + 64 * 1024)
      }),
    )

    it.effect('one connection runs at most maxInFlight requests; one more is denied with a hint until one ends', () =>
      Effect.gen(function* () {
        const installation = yield* start({ maxInFlight: 1 })
        const client = yield* connect(installation.server.wsUrl, { token: 'alice-token' })
        const running = yield* Effect.forkChild(client.invoke(hang, {}))
        yield* Deferred.await(installation.hangStarted)
        const refused = yield* Effect.flip(client.invoke(whoami, {}))
        assert.instanceOf(refused, OperationDenied)
        // The reason is what a person reads on every surface; the number and the setting stay in the hint.
        assert.strictEqual(refused instanceof OperationDenied ? refused.reason : '', 'The server is busy and did not take this')
        assert.include(refused instanceof OperationDenied ? refused.hint : '', 'server.maxInFlight')
        yield* Fiber.interrupt(running)
        yield* Deferred.await(installation.invokeCancelled)
        // The cancel lands asynchronously on the server; retry until the slot is free instead of sleeping.
        const freed = yield* client.invoke(whoami, {}).pipe(Effect.retry({ while: error => error instanceof OperationDenied, times: 50 }))
        assert.strictEqual(freed.participant, 'alice')
        assert.strictEqual(yield* Ref.get(installation.secretReads), 0)
      }),
    )
  })
})
