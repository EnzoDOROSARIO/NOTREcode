import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect, Exit, Layer, Ref } from 'effect'
import { HttpServerResponse } from 'effect/http'
import { Dns, NetAddress } from 'effect/net'
import { artifactsPut } from '../src/contracts.ts'
import { alice, artifactsKernel, httpStub, pngBytes, scratch } from './harness.ts'

/**
 * AT2: the URL guard resolves a name and the transport resolves it again to connect, so a name that answers public at
 * guard time and private at dial time reaches the private address. `pinnedHttp` makes the download dial the address the
 * guard approved, the way `web.fetch` already does (`plugins/web-tools/src/pinned-lookup.ts`).
 */

type NodeLookup = NonNullable<NodeHttpClient.HttpAgentOptions['lookup']>

/** What `packages/runtime/src/artifacts-builtin.ts` passes: the `node:http` client dialing through the guarded lookup. */
const pinnedHttp = (lookup: NodeLookup) => NodeHttpClient.layerNodeHttpOptions({ lookup })

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) throw new Error(`expected a failure, got ${JSON.stringify(exit.value)}`)
  const error = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  if (error === undefined || error._tag !== 'Fail') throw new Error('expected a typed failure')
  return error.error
}

describe('artifact URL sources dial the address the guard approved', () => {
  it.live('dials the checked address and keeps the checked name on the wire', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      const hosts: Array<string> = []
      const server = yield* httpStub(request =>
        Effect.sync(() => hosts.push(request.headers['host'] ?? '')).pipe(Effect.as(HttpServerResponse.uint8Array(pngBytes(), { contentType: 'image/png' }))),
      )
      const port = new URL(server.baseUrl).port
      const kernel = yield* artifactsKernel({
        scratch: dir,
        artifacts: {
          dns: Layer.orDie(Dns.layerStatic({ hosts: { 'site.test': ['127.0.0.1'] } })),
          allowHosts: ['127.0.0.0/8'],
          pinnedHttp,
          fetchTimeoutSeconds: 5,
        },
      })
      const stored = yield* kernel.invoke(artifactsPut, { url: `http://site.test:${port}/shots/dot.png` })
      assert.deepInclude(stored, { name: 'dot.png', mediaType: 'image/png' })
      assert.deepStrictEqual(hosts, [`site.test:${port}`], 'the Host header carries the name, not the address')
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('refuses the dial when the resolver answers private after the guard saw public', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      const server = yield* httpStub(() => Effect.succeed(HttpServerResponse.uint8Array(pngBytes(), { contentType: 'image/png' })))
      const port = new URL(server.baseUrl).port
      const calls = yield* Ref.make(0)
      const dns = Dns.make({
        lookup: () =>
          Ref.updateAndGet(calls, count => count + 1).pipe(Effect.map(count => [NetAddress.ipFromStringUnsafe(count === 1 ? '93.184.216.34' : '127.0.0.1')])),
      })
      const kernel = yield* artifactsKernel({
        scratch: dir,
        artifacts: { dns: Layer.succeed(Dns.Dns, dns), pinnedHttp, fetchTimeoutSeconds: 5 },
      })
      const refused = failureOf(yield* Effect.exit(kernel.invoke(artifactsPut, { url: `http://site.test:${port}/shots/dot.png` })))
      assert(refused._tag === 'ArtifactRejected')
      assert.strictEqual(refused.reason, 'fetch-failed')
      assert.lengthOf(server.received, 0, 'the socket never opened')
      assert.strictEqual(yield* Ref.get(calls), 2, 'the guard resolved the name once and the dial asked again')
    }).pipe(withInvocation(alice), Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
