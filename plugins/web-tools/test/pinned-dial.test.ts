import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Exit, Layer, Ref, type Scope } from 'effect'
import { Dns, NetAddress } from 'effect/net'
import { webFetch } from '../src/contracts.ts'
import { webToolsPlugin, type WebToolsOptions } from '../src/plugin.ts'
import { site } from './fixtures/site.ts'

/**
 * WT4: the guard resolves a name and the transport resolves it again, so a name that answers public at guard time and
 * private at dial time connects to the private address. These tests hold the dial to the address the guard approved.
 */
type NodeLookup = NonNullable<NodeHttpClient.HttpAgentOptions['lookup']>

const pinnedHttp = (lookup: NodeLookup) => NodeHttpClient.layerNodeHttpOptions({ lookup })

const kernelWith = (options: WebToolsOptions) => makeKernel([webToolsPlugin({ expose: false, ...options })])

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) throw new Error(`expected a failure, got ${JSON.stringify(exit.value)}`)
  const error = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  if (error === undefined || error._tag !== 'Fail') throw new Error('expected a typed failure')
  return error.error
}

const live = (name: string, body: () => Effect.Effect<void, unknown, Scope.Scope>) => it.live(name, () => Effect.scoped(body()))

describe('web.fetch dials the address the guard checked', () => {
  live('dials the checked address and keeps the checked name on the wire', () =>
    Effect.gen(function* () {
      const server = yield* site
      const port = new URL(server.baseUrl).port
      const options = {
        config: { fetch: { allowHosts: ['127.0.0.0/8'] } },
        dns: Layer.orDie(Dns.layerStatic({ hosts: { 'site.test': ['127.0.0.1'] } })),
        pinnedHttp,
      }
      const kernel = yield* kernelWith(options)
      const page = yield* kernel.invoke(webFetch, { url: `http://site.test:${port}/article` })
      assert.include(page.content, 'Every value has **one** owner', 'the body arrives over the approved address')
      assert.strictEqual(page.finalUrl, `http://site.test:${port}/article`, 'the URL keeps the name')
      const [request] = server.hits('/article')
      assert.strictEqual(request?.host, `site.test:${port}`, 'the Host header carries the name, not the address')
    }),
  )

  live('refuses the dial when the resolver answers private after the guard saw public', () =>
    Effect.gen(function* () {
      const server = yield* site
      const port = new URL(server.baseUrl).port
      const publicAddress = '93.184.216.34'
      const loopback = '127.0.0.1'
      const calls = yield* Ref.make(0)
      const dns = Dns.make({
        lookup: () =>
          Ref.updateAndGet(calls, count => count + 1).pipe(Effect.map(count => [NetAddress.ipFromStringUnsafe(count === 1 ? publicAddress : loopback)])),
      })
      const options = { config: { fetch: {} }, dns: Layer.succeed(Dns.Dns, dns), pinnedHttp }
      const kernel = yield* kernelWith(options)
      const refused = failureOf(yield* Effect.exit(kernel.invoke(webFetch, { url: `http://site.test:${port}/article` })))
      assert(refused._tag === 'WebFetchFailed')
      assert.strictEqual(refused.reason, 'network')
      assert.lengthOf(server.requests, 0, 'the socket never opened')
      assert.strictEqual(yield* Ref.get(calls), 2, 'the guard resolved the name once and the dial asked again')
    }),
  )
})
