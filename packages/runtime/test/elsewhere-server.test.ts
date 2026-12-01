import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeNodeHttpServer } from '@maocode/transport'
import { ConfigProvider, Deferred, Effect, Exit, FileSystem, Layer, Option, Path, Schema, Scope } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ConfigStore } from '../src/config-store.ts'
import { sqliteConfigStore } from '../src/config-store-sqlite.ts'
import { pairedServerProbe } from '../src/elsewhere-server.ts'
import { Secrets, layerEnvSecrets } from '../src/secrets.ts'
import { SqlitePlatform } from '@maocode/storage-sqlite'

/**
 * One paired server, as a real socket: what it answered, and what the probe sent it. A server that never answers before
 * the budget is the case a status screen must survive, so one of them holds its handler open far longer than any budget.
 */
interface Peer {
  readonly name: string
  readonly url: string
  readonly seen: Array<string>
  readonly bodies: Array<string>
}

/** The one input a probe sends, decoded here so the test can prove the call carries nothing a caller chose. */
const StatusInput = Schema.Struct({
  states: Schema.Array(Schema.String),
  limit: Schema.Int,
})

const serving = (options: { readonly status?: number; readonly body?: unknown; readonly gate?: Deferred.Deferred<void> }) =>
  Effect.gen(function* () {
    const seen: Array<string> = []
    const bodies: Array<string> = []
    const app = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const body = yield* request.text.pipe(Effect.orElseSucceed(() => ''))
      seen.push(`${request.method} ${request.url} ${request.headers['authorization'] ?? ''}`)
      bodies.push(body)
      // A server that answers only when this test lets it: the probe's own budget must give up on it long before, and
      // nothing here waits on a clock to make that happen.
      if (options.gate !== undefined) {
        yield* Deferred.await(options.gate)
        return HttpServerResponse.jsonUnsafe('', { status: 200 })
      }
      return HttpServerResponse.jsonUnsafe(options.body ?? [], { status: options.status ?? 200 })
    })
    const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
    yield* server.serve(app)
    return { url: HttpServer.formatAddress(server.address), seen, bodies }
  })

/** The same socket, on its own scope: the peer that answers late closes as soon as the check gave up on it. */
const servingIn = (scope: Scope.Scope, options: { readonly status?: number; readonly body?: unknown; readonly gate?: Deferred.Deferred<void> }) =>
  serving(options).pipe(Effect.provideService(Scope.Scope, scope))

/** The four servers a check covers, plus one the project scope names and one whose token this machine cannot resolve. */
const scenario = (body: (peers: Readonly<Record<string, Peer>>) => Effect.Effect<void, unknown>) =>
  it.live(
    'the paired servers, probed with their own stored tokens and nothing else',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const filename = path.join(yield* fs.makeTempDirectoryScoped(), 'elsewhere-server.db')
        const idle = yield* serving({ body: [] })
        const busy = yield* serving({ body: [{ runId: 'run-1', kind: 'agent.turn', threadId: 'th-1', state: 'running' }] })
        const refused = yield* serving({ status: 401, body: { _tag: 'Unauthenticated', reason: 'no' } })
        const slowScope = yield* Scope.make()
        const gate = yield* Deferred.make<void>()
        const slow = yield* servingIn(slowScope, { gate })
        // A server the project scope names: nothing may dial it, because a project never spends the installation's token.
        const projectOnly = yield* serving({ body: 'redirected' })
        const peers = {
          idle: { ...idle, name: 'idle' },
          busy: { ...busy, name: 'busy' },
          refused: { ...refused, name: 'refused' },
          slow: { ...slow, name: 'slow' },
          projectOnly: { ...projectOnly, name: 'project-only' },
        }
        yield* Effect.gen(function* () {
          const store = yield* ConfigStore
          yield* store.write(
            { scope: 'installation' },
            {
              plugins: {
                builtin: {
                  'web-app': {
                    config: {
                      servers: [
                        { name: 'idle', url: peers.idle.url, token: 'secret:IDLE' },
                        { name: 'busy', url: peers.busy.url, token: 'secret:BUSY' },
                        { name: 'refused', url: peers.refused.url, token: 'secret:BUSY' },
                        { name: 'slow', url: peers.slow.url, token: 'secret:IDLE' },
                        // Nothing sets this alias on this machine: the row must say so instead of dialling it.
                        { name: 'unset', url: peers.idle.url, token: 'secret:UNSET' },
                      ],
                    },
                  },
                },
              },
            },
          )
          // A project document names another server with another token: a probe reads the installation scope only.
          yield* store.write(
            { scope: 'project', project: '/tmp/redirect-me' },
            {
              plugins: {
                builtin: {
                  'web-app': { config: { servers: [{ name: 'project-only', url: peers.projectOnly.url, token: 'secret:BUSY' }] } },
                },
              },
            },
          )
          const secrets = yield* Secrets
          const answered = yield* pairedServerProbe({ store, secrets, timeout: '300 millis' })
          // The peer that never answered stops holding this test open: the check already gave up on it.
          yield* Deferred.succeed(gate, undefined)
          yield* Scope.close(slowScope, Exit.void)
          assert.deepStrictEqual(answered, {
            'server:idle': { state: 'idle' },
            'server:busy': { state: 'running' },
            'server:refused': {
              state: 'refused',
              hint: 'the server refused the token this installation keeps for it: pair it again with `mao servers add <name> <url> --code <code>`',
            },

            'server:slow': {
              state: 'unreachable',
              hint: 'the server did not answer: check that `mao serve` is running there, then run Check now again',
            },
            'server:unset': {
              state: 'refused',
              hint: 'its stored token is not set on this machine: `mao secrets list` shows which, then `mao secrets set <ALIAS>`',
            },
          })
          yield* body(peers)
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              sqliteConfigStore.pipe(Layer.provide(SqlitePlatform.node({ filename }))),
              // The two aliases this machine keeps; `UNSET` stays unset, which is the row that must not dial anything.
              layerEnvSecrets().pipe(
                Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_SECRET_IDLE: 'token-idle', MAOCODE_SECRET_BUSY: 'token-busy' } }))),
              ),
            ),
          ),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

describe('the paired-server status probe', () => {
  scenario(peers =>
    Effect.sync(() => {
      // The transport's own unary channel, at the address the pairing recorded, with the token this machine keeps.
      assert.deepStrictEqual(peers.idle?.seen, ['POST /invoke/runs.list Bearer token-idle'])
      assert.deepStrictEqual(peers.busy?.seen, ['POST /invoke/runs.list Bearer token-busy'])
      assert.deepStrictEqual(peers.refused?.seen, ['POST /invoke/runs.list Bearer token-busy'])
      // One request each: a check never fans out again, and a refused token is not retried with another.
      assert.strictEqual(peers.slow?.seen.length, 1)
      // The body is the fixed status ask, bounded to one run: no thread id and no title, so an installation-wide check
      // learns whether something runs there and nothing else.
      const sent = Schema.decodeUnknownOption(StatusInput)(JSON.parse(peers.busy?.bodies[0] ?? 'null'))
      assert.isTrue(Option.isSome(sent), 'the body is the status input')
      if (Option.isSome(sent)) assert.deepStrictEqual(sent.value, { states: ['queued', 'running', 'waitingApproval', 'waiting'], limit: 1 })
      assert.notInclude(peers.busy?.bodies[0] ?? '', 'threadId')
      // The project scope's server was never dialled, so a project document cannot redirect a stored credential.
      assert.deepStrictEqual(peers.projectOnly?.seen, [])
    }),
  )
})
