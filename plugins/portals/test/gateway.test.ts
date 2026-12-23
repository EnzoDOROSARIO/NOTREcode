import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeHttpClient from '@effect/platform-node/NodeHttpClient'
import * as NodeHttpServerRequest from '@effect/platform-node/NodeHttpServerRequest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { makeMembersPlugin } from '@notrecode/members'
import { orgsCreate, threadsShare, threadsUnshare } from '@notrecode/members/contracts'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { makeNodeHttpServer } from '@notrecode/transport'
import { Effect, FileSystem, Layer, Path, Queue, type Scope } from 'effect'
import { HttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { TestClock } from 'effect/testing'
import { type PortalsPluginOptions, portalsOpen, portalsTicket, portalsPlugin } from '../src/index.ts'
import { numbered, pausedBrowser, sentBeforeStall } from './slow-reader.ts'

/**
 * The browser gateway `notre serve` runs: one listener per open portal on its own origin, where a ticket buys an
 * `HttpOnly` cookie exactly once and every request after it is forwarded to the owner's local port as the cookie's
 * participant. These tests use a real HTTP app, a real listener and real `fetch` calls, so the ticket, cookie, expiry and
 * revoke paths are proven end to end instead of mocked.
 */

const alice = human('alice')
const guest = human('guest:inv_a:1', { correlationId: 'corr-guest' })

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'portals.db')
})

/** The local app a portal carries: its body, and the headers it saw, so the test can prove what reached it. */
const fixturePort = Effect.gen(function* () {
  const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1' })
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest

      const cookie = request.headers.cookie ?? ''
      return HttpServerResponse.text(JSON.stringify({ path: request.url, cookie, viewer: request.headers['x-notre-portal-viewer'] ?? '' }))
    }),
  )

  return Number(new URL(HttpServer.formatAddress(server.address)).port)
})

/** A dev server that sends numbered frames as fast as its own socket takes them, and reports each one it got rid of. */
const chattyApp = (options: { readonly total: number; readonly size: number }) =>
  Effect.gen(function* () {
    const sent = yield* Queue.unbounded<number>()
    const server = yield* makeNodeHttpServer({ port: 0, host: '127.0.0.1', websocket: { clientTracking: false } })
    yield* server.serve(
      Effect.scoped(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          if (request.headers.upgrade === undefined) return HttpServerResponse.text('the app')
          const connection = NodeHttpServerRequest.toIncomingMessage(request).socket
          const socket = yield* request.upgrade
          yield* socket.reader
          const writer = yield* socket.writer
          for (let index = 0; index < options.total; index++) {
            yield* writer.write(numbered(index, options.size))
            if (connection.writableNeedDrain)
              yield* Effect.callback<void>(resume => {
                connection.once('drain', () => resume(Effect.void))
              })
            yield* Queue.offer(sent, index)
          }
          yield* writer.write(new Socket.CloseEvent(1000, 'all sent'))

          return HttpServerResponse.empty()
        }),
      ),
    )

    return { port: Number(new URL(HttpServer.formatAddress(server.address)).port), sent }
  })

const createThread = (kernel: KernelShape) => kernel.invoke(threadsCreate, { title: 'Portal fixture' }).pipe(withInvocation(alice))

const share = (kernel: KernelShape, thread: string, who: string) =>
  kernel.invoke(threadsShare, { thread, with: who, rights: ['read'] }).pipe(withInvocation(alice))

const unshare = (kernel: KernelShape, thread: string, who: string) => kernel.invoke(threadsUnshare, { thread, with: who }).pipe(withInvocation(alice))

const open = (kernel: KernelShape, thread: string, port: number, ttlSeconds: number) =>
  kernel.invoke(portalsOpen, { thread, port, ttlSeconds }).pipe(withInvocation(alice))

const ticket = (kernel: KernelShape, who: Invocation, id: string) => kernel.invoke(portalsTicket, { id }).pipe(withInvocation(who))

const cookieOf = (response: Response) => {
  const header = response.headers.getSetCookie().find(value => value.startsWith('notre_portal_'))
  assert.isDefined(header, 'the ticket exchange sets the portal cookie')
  return header.split(';')[0] ?? ''
}

/** One browser navigation: the ticket URL, then the same cookie on a page request. */
const browse = async (url: string) => {
  const entered = await fetch(url, { redirect: 'manual' })
  const cookie = cookieOf(entered)
  const page = await fetch(`${new URL(url).origin}/`, { headers: { cookie } })
  return { entered, cookie, page, body: await page.text() }
}

interface ScenarioOptions {
  readonly portals?: PortalsPluginOptions
}

const scenario = (title: string, body: (kernel: KernelShape) => Effect.Effect<void, unknown, Scope.Scope>, options: ScenarioOptions = {}) =>
  it.effect(
    title,
    () =>
      Effect.gen(function* () {
        const filename = yield* databaseFile
        yield* TestClock.setTime(1_000_000)
        yield* Effect.gen(function* () {
          const httpClient = yield* HttpClient.HttpClient
          const webSocket = yield* Socket.WebSocketConstructor
          const kernel = yield* makeKernelWithBus([
            threadsPlugin,
            makeMembersPlugin({ owners: [alice.participant.id] }),
            portalsPlugin({
              owner: alice.participant,
              gateway: { bindHost: '127.0.0.1', urlHost: '127.0.0.1' },
              httpClient,
              socket: webSocket,
              ...options.portals,
            }),
          ])
          yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(alice))
          yield* body(kernel)
        }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerUndici, Socket.layerWebSocketConstructorGlobal))),
    15_000, // real HTTP servers, real listeners and real fetch calls; this machine runs under load 20-45
  )

describe('portal gateway', () => {
  scenario('exchanges a guest ticket for a cookie once, then forwards the page to the local app', kernel =>
    Effect.gen(function* () {
      const port = yield* fixturePort
      const thread = yield* createThread(kernel)
      yield* share(kernel, thread.id, 'guest:inv_a:*')
      const portal = yield* open(kernel, thread.id, port, 3_600)
      const { url } = yield* ticket(kernel, guest, portal.id)
      assert.include(url, '/__notre_portal/enter?t=')

      const first = yield* Effect.promise(() => browse(url))
      assert.strictEqual(first.entered.status, 302, 'the ticket redirects to the portal origin')
      assert.include(first.entered.headers.getSetCookie().join('\n'), 'HttpOnly', 'the portal cookie is HttpOnly')
      assert.strictEqual(first.page.status, 200)
      const body: { readonly path: string; readonly cookie: string; readonly viewer: string } = JSON.parse(first.body)
      assert.strictEqual(body.path, '/')
      assert.strictEqual(body.viewer, 'human', 'the app learns the viewer kind, never the participant id')
      assert.notInclude(body.cookie, 'notre_portal_', 'the portal cookie never reaches the carried app')

      // One ticket, one browser session: the same URL again is refused, and the cookie that came from it still works.
      const replay = yield* Effect.promise(() => fetch(url, { redirect: 'manual' }))
      assert.strictEqual(replay.status, 401)
      assert.include(yield* Effect.promise(() => replay.text()), 'spent or expired')
      const kept = yield* Effect.promise(() => fetch(new URL(url).origin + '/', { headers: { cookie: first.cookie } }))
      assert.strictEqual(kept.status, 200, 'the session the ticket bought keeps working')
    }),
  )

  scenario('refuses an expired portal and a viewer who lost the thread’s read grant', kernel =>
    Effect.gen(function* () {
      const port = yield* fixturePort
      const thread = yield* createThread(kernel)
      yield* share(kernel, thread.id, 'guest:inv_a:*')
      const portal = yield* open(kernel, thread.id, port, 60)
      const entry = yield* ticket(kernel, guest, portal.id)
      const { cookie } = yield* Effect.promise(() => browse(entry.url))
      const origin = new URL(entry.url).origin
      assert.strictEqual((yield* Effect.promise(() => fetch(origin + '/', { headers: { cookie } }))).status, 200)

      // The portal expires: the cookie is still a valid session, but the portal it names is gone.
      yield* TestClock.adjust('61 seconds')
      const expired = yield* Effect.promise(() => fetch(origin + '/', { headers: { cookie } }))
      assert.strictEqual(expired.status, 410)
      assert.include(yield* Effect.promise(() => expired.text()), 'expired')

      // A fresh portal whose viewer loses the grant: the same cookie is refused on the next request.
      const second = yield* open(kernel, thread.id, port, 3_600)
      const fresh = yield* ticket(kernel, guest, second.id)
      const { cookie: secondCookie } = yield* Effect.promise(() => browse(fresh.url))
      const secondOrigin = new URL(fresh.url).origin
      assert.strictEqual((yield* Effect.promise(() => fetch(secondOrigin + '/', { headers: { cookie: secondCookie } }))).status, 200)
      yield* unshare(kernel, thread.id, 'guest:inv_a:*')
      const revoked = yield* Effect.promise(() => fetch(secondOrigin + '/', { headers: { cookie: secondCookie } }))
      assert.strictEqual(revoked.status, 403)
      assert.include(yield* Effect.promise(() => revoked.text()), 'refused this browser')
    }),
  )

  scenario('a browser with no cookie gets the recovery page, never the local app', kernel =>
    Effect.gen(function* () {
      const port = yield* fixturePort
      const thread = yield* createThread(kernel)
      const portal = yield* open(kernel, thread.id, port, 3_600)
      const { url } = yield* ticket(kernel, alice, portal.id)
      const origin = new URL(url).origin
      const bare = yield* Effect.promise(() => fetch(origin + '/'))
      assert.strictEqual(bare.status, 401)
      const text = yield* Effect.promise(() => bare.text())
      assert.include(text, 'needs a fresh link')
      assert.include(text, 'notre portals ticket', 'the page names the command that fixes it')
    }),
  )

  scenario(
    'a browser that stops reading its WebSocket stops the dev server, then gets every frame',
    kernel =>
      Effect.gen(function* () {
        // 64 MiB: more than the kernel's own socket buffers hold on Linux and macOS, so only a bound of ours can stop it.
        const total = 1_024
        const size = 64 * 1024
        const app = yield* chattyApp({ total, size })
        const thread = yield* createThread(kernel)
        const portal = yield* open(kernel, thread.id, app.port, 3_600)
        const { url } = yield* ticket(kernel, alice, portal.id)
        const { cookie } = yield* Effect.promise(() => browse(url))
        const browser = yield* pausedBrowser({ url: new URL(url).origin.replace(/^http/, 'ws'), headers: { cookie } })

        const held = (yield* TestClock.withLive(sentBeforeStall(app.sent, total))) * size
        assert.isAtMost(held, 32 * 1024 * 1024, 'the browser that does not read holds the dev server back')

        assert.deepStrictEqual(
          yield* browser.readAll,
          Array.from({ length: total }, (_, index) => index),
        )
      }),
    // The constructor `notre serve` uses, not the test's own.
    { portals: { socket: undefined } },
  )
})
