import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { type Participant } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { connect } from '../src/client.ts'
import { layerStaticTokens, serve } from '../src/index.ts'
import { makeFixtures, sessionFacts, sessionFactsWrite } from './fixtures.ts'

/**
 * What the live session tells an operation about where its caller is: `local` is this machine's own page or not, and
 * `connection` is the browser connection a session belongs to. `POST /invoke` carries no connection of its own (the
 * pairing code refuses a caller without one), so it keeps it undefined while still saying where the call came from.
 */

const alice: Participant = { id: 'alice', kind: 'human' }
const tokens = new Map([['alice-token', { participant: alice, scope: {} }]])

describe('live session', () => {
  it.effect('an HTTP call has no connection, and still says it came from this machine', () =>
    Effect.gen(function* () {
      const fixtures = yield* makeFixtures
      const kernel = yield* makeKernel([fixtures.plugin])
      const server = yield* serve({ expose: () => true, port: 0 }).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(tokens)))
      const client = yield* HttpClient.HttpClient
      const response = yield* client.execute(
        HttpClientRequest.post(`${server.url}/invoke/${sessionFacts.id}`).pipe(
          HttpClientRequest.bodyText('{}', 'application/json'),
          HttpClientRequest.setHeader('authorization', 'Bearer alice-token'),
        ),
      )
      assert.strictEqual(response.status, 200)
      const answer = yield* response.json
      assert.deepStrictEqual(answer, { known: true, connection: false, local: true })
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  )

  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('a browser connection has its connection, and says it came from this machine', () =>
      Effect.gen(function* () {
        const fixtures = yield* makeFixtures
        const kernel = yield* makeKernel([fixtures.plugin])
        const server = yield* serve({ expose: () => true }).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(tokens)))
        const client = yield* connect(server.wsUrl, { token: 'alice-token', client: { kind: 'web', name: 'NOTREcode web' } })
        assert.deepStrictEqual(yield* client.invoke(sessionFacts, {}), { known: true, connection: true, local: true })
        // A write has a session of its own, which outlives its caller: it says where the call came from too.
        assert.deepStrictEqual(yield* client.invoke(sessionFactsWrite, {}), { known: true, connection: true, local: true })
      }),
    )
  })
})
