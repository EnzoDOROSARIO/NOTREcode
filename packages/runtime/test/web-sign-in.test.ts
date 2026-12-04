import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { connect } from '@maocode/transport/client'
import { Effect, FileSystem, Layer, Option, Path, type Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { Runtime, server } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const ownerToken = 'owner-token-5e09'

/** What `mao serve` leaves a fresh home on loopback: the minted owner credential and nothing else. */
const ownerConfig = (extra: Readonly<Record<string, Schema.Json>> = {}): Schema.Json => ({
  participant: { id: 'owner', kind: 'human' },
  server: { host: '127.0.0.1', port: 0, tokens: [{ token: 'secret:SERVER_OWNER', participant: { id: 'owner', kind: 'human' } }] },
  ...extra,
})

const serverLayer = (home: string) => server({ project: null, pluginLoad: 'off' }).pipe(Layer.provide(environment({ MAOCODE_HOME: home })))

const request = (options: { readonly method: 'GET' | 'POST'; readonly url: string; readonly headers?: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const base =
      options.method === 'GET'
        ? HttpClientRequest.get(options.url)
        : HttpClientRequest.post(options.url).pipe(HttpClientRequest.bodyText('{}', 'application/json'))
    const sent = Object.entries(options.headers ?? {}).reduce((each, [name, value]) => HttpClientRequest.setHeader(each, name, value), base)
    const response = yield* client.execute(sent)
    return { status: response.status, body: yield* response.text }
  }).pipe(Effect.orDie)

const withOwnerHome = <A, E, R>(config: Schema.Json, body: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* dirs.writeJson(dirs.installationFile, config)
    yield* fs.makeDirectory(path.join(dirs.home, 'secrets'), { recursive: true })
    yield* fs.writeFileString(path.join(dirs.home, 'secrets', 'SERVER_OWNER'), `${ownerToken}\n`)
    return yield* body.pipe(Effect.provide(serverLayer(dirs.home)))
  }).pipe(Effect.scoped)

/** A loopback server boots per test, 0.2–0.9 s warm and 1.2–2.5 s under load (web-serve.test.ts measured the same boot). */
const timeout = 10_000

describe('browser sign-in on a loopback server', () => {
  // Node's own HTTP client, not fetch: fetch drops a Host header, and the Host is what a rebinding attack changes.
  it.layer(Layer.mergeAll(NodeSocket.layerWebSocketConstructor, NodeHttpClient.layerNodeHttp, platform), { excludeTestServices: true })(it => {
    it.effect(
      'with sign-in on (the default) a browser holds no credential until it signs in, and any Host is answered',
      () =>
        withOwnerHome(
          ownerConfig(),
          Effect.gen(function* () {
            const running = Option.getOrThrow((yield* Runtime).server)
            const local = yield* request({ method: 'GET', url: `${running.url}/web/local` })
            assert.notInclude(local.body, '"token"', 'no route hands a browser a credential without a sign-in')
            assert.strictEqual((yield* request({ method: 'POST', url: `${running.url}/invoke/threads.list` })).status, 401, 'a call without a token is refused')
            const refused = yield* Effect.flip(Effect.scoped(connect(running.wsUrl, { token: 'not-a-session' })))
            assert.strictEqual(refused._tag, 'Unauthenticated', 'a WebSocket with an unknown token is refused')
            const foreign = yield* request({ method: 'GET', url: `${running.url}/`, headers: { host: 'rebound.example:80' } })
            assert.notStrictEqual(foreign.status, 403, 'sign-in is the guard, so a foreign Host still reaches the sign-in page')
          }),
        ),
      timeout,
    )
  })
})
