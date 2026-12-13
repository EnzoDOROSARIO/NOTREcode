import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { secretsRemove, secretsSet } from '@notrecode/runtime-contracts/secret-backends'
import { HomeSecrets, layerEnvSecrets, SecretNotFound } from '@notrecode/runtime-contracts/secrets'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { layerStaticTokens, makeNodeHttpServer } from '@notrecode/transport'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path, Redacted } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { mcpServersAdd, mcpServersConfig, mcpServersLogin, mcpServersLoginComplete, mcpServersLogout, mcpServersRefresh } from '../src/contracts.ts'
import { makeHttpApp, mcpPlugin } from '../src/index.ts'
import { notesPlugin } from './fixtures/notes.ts'

/** The upstream endpoint's own credential: the provider below lets a request through only with a token it issued. */
const upstreamToken = 'upstream-token'
const owner: Invocation = { participant: { id: 'owner', kind: 'human' }, scope: {}, correlationId: 'test' }
const agent: Invocation = { participant: { id: 'agent:default', kind: 'agent' }, scope: {}, correlationId: 'test' }

/** What the provider saw, and which access tokens it accepts right now. */
interface Provider {
  valid: Set<string>
  challenge: string | undefined
  refreshes: number
}

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')

const s256 = (verifier: string) =>
  Effect.map(
    Effect.promise(() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))),
    digest => base64Url(new Uint8Array(digest)),
  )

/**
 * A remote MCP server behind OAuth, as a hosted one runs it: protected-resource and authorization-server metadata,
 * dynamic registration, an authorize step that answers the browser's redirect as text (the test is the browser), a token
 * endpoint that checks the PKCE verifier and rotates refresh tokens, and `/mcp`, which answers 401 with the metadata URL
 * to anything without a token it issued and forwards the rest to a real notrecode MCP endpoint.
 */
const hostedServer = Effect.gen(function* () {
  const provider: Provider = { valid: new Set(), challenge: undefined, refreshes: 0 }
  const upstreamKernel = yield* makeKernel([mcpPlugin(), notesPlugin])
  const app = yield* makeHttpApp({ kernel: upstreamKernel, onBehalfOf: { id: 'owner', kind: 'human' }, path: '/mcp' }).pipe(
    Effect.provide(layerStaticTokens(new Map([[upstreamToken, { participant: { id: 'remote-owner', kind: 'human' as const }, scope: {} }]]))),
  )
  const upstream = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  yield* upstream.serve(app)
  const upstreamUrl = `${HttpServer.formatAddress(upstream.address)}/mcp`
  const front = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  const base = HttpServer.formatAddress(front.address)
  const issue = (access: string, refresh: string) => {
    provider.valid = new Set([access])
    return HttpServerResponse.jsonUnsafe({ access_token: access, token_type: 'Bearer', refresh_token: refresh, expires_in: 3600 })
  }
  yield* front.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const url = new URL(request.url, base)
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource'))
        return HttpServerResponse.jsonUnsafe({ resource: `${base}/mcp`, authorization_servers: [base] })
      if (url.pathname === '/.well-known/oauth-authorization-server')
        return HttpServerResponse.jsonUnsafe({
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
        })
      if (url.pathname === '/register') return HttpServerResponse.jsonUnsafe({ client_id: 'notrecode-client' })
      if (url.pathname === '/authorize') {
        assert.strictEqual(url.searchParams.get('code_challenge_method'), 'S256')
        assert.strictEqual(url.searchParams.get('client_id'), 'notrecode-client')
        provider.challenge = url.searchParams.get('code_challenge') ?? undefined
        return HttpServerResponse.text(`${url.searchParams.get('redirect_uri')}?code=code-1&state=${url.searchParams.get('state')}`)
      }
      if (url.pathname === '/token') {
        const form = new URLSearchParams(yield* request.text)
        if (form.get('grant_type') === 'authorization_code') {
          const proved = form.get('code') === 'code-1' && (yield* s256(form.get('code_verifier') ?? '')) === provider.challenge
          return proved ? issue('access-1', 'refresh-1') : HttpServerResponse.jsonUnsafe({ error: 'invalid_grant' }, { status: 400 })
        }
        if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === 'refresh-1') {
          provider.refreshes += 1
          return issue('access-2', 'refresh-2')
        }
        return HttpServerResponse.jsonUnsafe({ error: 'invalid_grant' }, { status: 400 })
      }
      if (request.method !== 'POST') return HttpServerResponse.empty({ status: 405 })
      const bearer = request.headers['authorization']?.replace(/^Bearer /u, '')
      if (bearer === undefined || !provider.valid.has(bearer))
        return HttpServerResponse.empty({
          status: 401,
          headers: { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` },
        })
      const client = yield* HttpClient.HttpClient
      const session = request.headers['mcp-session-id']
      const forward = HttpClientRequest.post(upstreamUrl).pipe(
        HttpClientRequest.setHeaders({
          authorization: `Bearer ${upstreamToken}`,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          'mcp-protocol-version': request.headers['mcp-protocol-version'] ?? '2025-11-25',
        }),
        HttpClientRequest.bodyText(yield* request.text, 'application/json'),
      )
      const forwarded = yield* client
        .execute(session === undefined ? forward : HttpClientRequest.setHeader('mcp-session-id', session)(forward))
        .pipe(Effect.scoped)
      const response = HttpServerResponse.text(yield* forwarded.text, {
        status: forwarded.status,
        headers: { 'content-type': forwarded.headers['content-type'] ?? 'application/json' },
      })

      const issued = forwarded.headers['mcp-session-id']
      return issued === undefined ? response : HttpServerResponse.setHeader('mcp-session-id', issued)(response)
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  )

  return { provider, url: `${base}/mcp` }
})

/** `secrets.set` and `secrets.remove` over the home's secrets directory, the file backend the runtime reads too. */
const fileSecrets = (directory: string) =>
  definePlugin({
    id: 'test-secrets',
    version: '1',
    operations: [secretsSet, secretsRemove],
    setup: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path

      return [
        contribute(secretsSet).impl({
          name: 'file',
          run: input =>
            Effect.gen(function* () {
              const alias = input.alias ?? 'UNNAMED'
              yield* HomeSecrets.write({ directory, alias, value: Redacted.value(input.value) }).pipe(
                Effect.orDie,
                Effect.provideService(FileSystem.FileSystem, fs),
                Effect.provideService(Path.Path, path),
              )

              return { alias, reference: `secret:${alias}`, store: 'file', location: directory }
            }),
        }),
        contribute(secretsRemove).impl({
          name: 'file',
          run: input =>
            fs.remove(path.join(directory, input.alias)).pipe(
              Effect.as({ alias: input.alias, store: 'file' }),
              Effect.mapError(() => new SecretNotFound({ ref: `secret:${input.alias}`, variable: input.alias, message: 'absent', hint: 'none' })),
            ),
        }),
      ]
    }),
  })

const stored = (directory: string, alias: string) => Effect.flatMap(FileSystem.FileSystem, fs => Effect.option(fs.readFileString(`${directory}/${alias}`)))

/** The browser: opens the authorization URL and follows the provider back to the redirect with its code and state. */
const browse = (authorizationUrl: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const location = new URL(
      yield* client.get(authorizationUrl).pipe(
        Effect.flatMap(response => response.text),
        Effect.scoped,
      ),
    )

    return { code: location.searchParams.get('code') ?? '', state: location.searchParams.get('state') ?? '' }
  }).pipe(Effect.provide(FetchHttpClient.layer))

const installation = (directory: string) =>
  Layer.mergeAll(
    SqlitePlatform.node({ filename: ':memory:' }),
    NodeServices.layer,
    layerEnvSecrets({ homeSecrets: directory }).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
  )

const asOwner = <A, E, R>(effect: Effect.Effect<A, E, R>) => withInvocation(owner)(effect)

const signIn = (kernel: KernelShape) =>
  Effect.gen(function* () {
    const started = yield* asOwner(kernel.invoke(mcpServersLogin, { name: 'remote', redirectUri: 'http://127.0.0.1:1/callback' }))
    const answer = yield* browse(started.authorizationUrl)
    assert.strictEqual(answer.state, started.state)
    return yield* asOwner(kernel.invoke(mcpServersLoginComplete, answer))
  })

describe('remote MCP sign-in (OAuth)', () => {
  it.live(
    'signs in once, keeps the tokens as secret references, refreshes a refused token and signs out',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-mcp-oauth-' })
          const hosted = yield* hostedServer
          yield* Effect.gen(function* () {
            const kernel = yield* makeKernel([mcpPlugin({ defaultExposures: false }), fileSecrets(directory)])
            const before = yield* kernel.invoke(mcpServersAdd, { server: { name: 'remote', transport: { _tag: 'Http', url: hosted.url } } })
            assert.strictEqual(before.state, 'failed')
            assert.match(before.error ?? '', /sign in with `notre mcp login remote`/)

            const status = yield* signIn(kernel)
            assert.strictEqual(status.state, 'connected', status.error ?? '')
            assert.isTrue(status.operations.some(id => id.startsWith('mcp.remote.')))
            assert.notInclude(JSON.stringify(status), 'access-1', 'no answer carries a token')
            assert.deepStrictEqual(yield* stored(directory, 'MCP_REMOTE_TOKEN'), Option.some('Bearer access-1'))
            assert.deepStrictEqual(yield* stored(directory, 'MCP_REMOTE_REFRESH'), Option.some('refresh-1'))
            const [config] = yield* kernel.invoke(mcpServersConfig, { name: 'remote' })
            assert.deepStrictEqual(config?.server.transport, { _tag: 'Http', url: hosted.url, headers: { Authorization: 'secret:MCP_REMOTE_TOKEN' } })

            // The provider expires the access token: the next connect is refused, refreshes once and goes on.
            hosted.provider.valid = new Set()
            const [refreshed] = yield* asOwner(kernel.invoke(mcpServersRefresh, { name: 'remote' }))
            assert.strictEqual(refreshed?.state, 'connected', refreshed?.error ?? '')
            assert.strictEqual(hosted.provider.refreshes, 1)
            assert.deepStrictEqual(yield* stored(directory, 'MCP_REMOTE_TOKEN'), Option.some('Bearer access-2'))
            assert.deepStrictEqual(yield* stored(directory, 'MCP_REMOTE_REFRESH'), Option.some('refresh-2'))

            const denied = yield* Effect.flip(withInvocation(agent)(kernel.invoke(mcpServersLogin, { name: 'remote', redirectUri: 'http://127.0.0.1:1/' })))
            assert.strictEqual(denied._tag, 'OperationDenied')

            const out = yield* asOwner(kernel.invoke(mcpServersLogout, { name: 'remote', confirm: true }))
            assert.deepStrictEqual(out, { name: 'remote', signedOut: true })
            assert.isTrue(Option.isNone(yield* stored(directory, 'MCP_REMOTE_TOKEN')))
            const [after] = yield* kernel.invoke(mcpServersConfig, { name: 'remote' })
            assert.deepStrictEqual(after?.server.transport, { _tag: 'Http', url: hosted.url, headers: {} })
          }).pipe(Effect.provide(installation(directory)))
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename: ':memory:' }), layerEnvSecrets()))),
    20_000,
  )
})
