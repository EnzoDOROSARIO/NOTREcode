import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { layerStaticTokens, makeNodeHttpServer } from '@maocode/transport'
import { Effect, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from 'effect/http'
import { mcpServersAdd } from '../src/contracts.ts'
import { makeHttpApp, mcpPlugin } from '../src/index.ts'
import { notesAdd, notesList, notesPlugin } from './fixtures/notes.ts'
import { services } from './harness.ts'

const token = 'test-token-bob'
// A human's token: the approval guard asks only `mcp` callers, so a write succeeding proves the token's participant ran it.
const bob = { participant: { id: 'bob', kind: 'human' as const }, scope: {} }

/** One installation serving its exposed operations over Streamable HTTP on a real socket. */
const serving = Effect.gen(function* () {
  const kernel = yield* makeKernel([mcpPlugin({ defaultExposures: false }), notesPlugin])
  const app = yield* makeHttpApp({ kernel, onBehalfOf: { id: 'owner', kind: 'human' }, path: '/mcp' }).pipe(
    Effect.provide(layerStaticTokens(new Map([[token, bob]]))),
  )
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  yield* server.serve(app)
  return { kernel, url: `${HttpServer.formatAddress(server.address)}/mcp` }
})

const Notes = Schema.Struct({ text: Schema.String })

describe('MCP over Streamable HTTP', () => {
  it.live(
    'another installation registers the served tools through its MCP client, with the token from a secret reference',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const remote = yield* serving
          yield* remote.kernel.invoke(notesAdd, { text: 'shared note' })

          const kernel = yield* makeKernel([mcpPlugin({ defaultExposures: false })])
          const status = yield* kernel.invoke(mcpServersAdd, {
            server: { name: 'remote', transport: { _tag: 'Http', url: remote.url, headers: { authorization: 'secret:REMOTE_MCP' } } },
          })
          assert.strictEqual(status.state, 'connected', status.error ?? '')
          assert.deepStrictEqual([...status.operations].sort(), ['mcp.remote.notes.add', 'mcp.remote.notes.list'])
          const listed = yield* kernel.invokeEncoded('mcp.remote.notes.list', {}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Notes)))
          assert.include(listed.text, 'shared note')
          yield* kernel.invokeEncoded('mcp.remote.notes.add', { text: 'from bob' })
          assert.deepStrictEqual(
            (yield* remote.kernel.invoke(notesList, {})).map(note => note.text),
            ['shared note', 'from bob'],
          )
        }),
      ).pipe(Effect.provide(services({ MAOCODE_SECRET_REMOTE_MCP: `Bearer ${token}` }))),
    // A real socket and two kernels with SQLite; well under a second here, the margin is for loaded CI machines.
    10_000,
  )

  it.live('refuses a request without a known bearer token before it reaches the MCP server', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const remote = yield* serving
        const client = yield* HttpClient.HttpClient
        const request = HttpClientRequest.post(remote.url).pipe(HttpClientRequest.bodyJsonUnsafe({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))
        const missing = yield* client.execute(request)
        assert.strictEqual(missing.status, 401)
        const wrong = yield* client.execute(request.pipe(HttpClientRequest.bearerToken('nope')))
        assert.strictEqual(wrong.status, 401)
      }),
    ).pipe(Effect.provide([services(), FetchHttpClient.layer])),
  )
})
