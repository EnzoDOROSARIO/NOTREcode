import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, Kernel, withInvocation } from '@maocode/kernel'
import { threadsShare } from '@maocode/members/contracts'
import { messagesSend, threadsCreate, threadsGet } from '@maocode/threads/contracts'
import { connect } from '@maocode/transport/client'
import { webGuestLogin, webRedeem } from '@maocode/web-app/contracts'
import { Effect, Layer, Option, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { Runtime, server } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * The `@guest` ceiling the runtime wires for an invitation's browser sessions, over a real `mao serve` server profile in a
 * temp home: `web-app-builtin.ts` hands the resolver its ceiling names, and `server.ts` keeps the ceiling a browser
 * session brought instead of replacing it with `server.expose`. Neither half alone is safe: without the first a guest
 * cannot sign in at all, and without the second the guest is widened to everything the installation serves.
 */

const aliceToken = 'alice-token-h4'
const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'corr-h4-alice' }
const root: Invocation = { participant: { id: 'root', kind: 'human' }, scope: {}, correlationId: 'corr-h4-root' }

/** One invitation's guests, and the thread it shares: the members rule scopes the thread, the ceiling the operations. */
const guestPrefix = 'guest:inv_h4'

/** A served installation that exposes `@guest` beside the ordinary groups, so only the credential's own ceiling narrows it. */
const servedConfig = {
  server: {
    host: '127.0.0.1',
    port: 0,
    expose: ['@default', '@ui', '@guest'],
    tokens: [{ token: 'secret:ALICE', participant: { id: 'alice', kind: 'human' } }],
  },
}

const serverLayer = (home: string) =>
  server({ project: null, pluginLoad: 'off' }).pipe(Layer.provide(environment({ MAOCODE_HOME: home, MAOCODE_SECRET_ALICE: aliceToken })))

const post = (options: { readonly url: string; readonly body: string; readonly headers?: Readonly<Record<string, string>> | undefined }) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.post(options.url).pipe(HttpClientRequest.bodyText(options.body, 'application/json'))
    const sent = Object.entries(options.headers ?? {}).reduce((each, [name, value]) => HttpClientRequest.setHeader(each, name, value), request)
    const response = yield* client.execute(sent)
    return { status: response.status, body: yield* response.text }
  }).pipe(Effect.orDie)

const postInvoke = (options: { readonly url: string; readonly operation: string; readonly token: string; readonly body?: unknown }) =>
  post({
    url: `${options.url}/invoke/${options.operation}`,
    body: JSON.stringify(options.body ?? {}),
    headers: { authorization: `Bearer ${options.token}` },
  })

/** The code a browser sends back: it lives in the fragment, next to the thread the invitation names. */
const codeOf = (link: string): string => {
  const marker = '#login='
  const at = link.indexOf(marker)
  assert.notStrictEqual(at, -1, 'the guest link carries its code in the fragment')
  return link.slice(at + marker.length)
}

/** Redeems a code over the served origin: what the page does with the link the invite plugin handed out. */
const redeem = (options: { readonly url: string; readonly code: string }) =>
  post({
    url: `${options.url}/web/login`,
    body: JSON.stringify({ code: options.code }),
    headers: { origin: options.url, 'content-type': 'application/json' },
  }).pipe(
    Effect.map(answer => {
      assert.strictEqual(answer.status, 200, answer.body)
      return Schema.decodeUnknownSync(Schema.fromJsonString(webRedeem.output))(answer.body)
    }),
  )

/**
 * A thread shared with one invitation's guests, and the link it minted: the kernel is in process here because
 * `web.guestLogin` is Internal, so only the `invites` plugin's own setup calls it in production.
 */
const invitation = (options: { readonly origin: string }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const invited = yield* kernel.invoke(threadsCreate, { title: 'Invited' }).pipe(withInvocation(root))
    yield* kernel
      .invoke(threadsShare, { thread: invited.id, with: `${guestPrefix}:*`, rights: ['read', 'queue'] })
      .pipe(withInvocation(root))
    const minted = yield* kernel
      .invoke(webGuestLogin, {
        prefix: guestPrefix,
        ceiling: '@guest',
        maxUses: 1,
        ttlSeconds: 300,
        thread: invited.id,
        origin: options.origin,
      })
      .pipe(withInvocation(root))
    return { invited, minted }
  })

describe('a browser guest on a real mao serve', () => {
  it.layer(Layer.mergeAll(NodeSocket.layerWebSocketConstructor, FetchHttpClient.layer, platform), { excludeTestServices: true })(it => {
    it.effect(
      'web.guestLogin mints a link that redeems into a numbered guest session calling @guest operations on its thread',
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          yield* dirs.writeJson(dirs.installationFile, servedConfig)
          yield* Effect.gen(function* () {
            const running = Option.getOrThrow((yield* Runtime).server)
            const { invited, minted } = yield* invitation({ origin: running.url })
            assert.isTrue(minted.link.startsWith(`${running.url}/?thread=${invited.id}#login=`), 'the link names this server and thread')
            const code = codeOf(minted.link)

            const session = yield* redeem({ url: running.url, code })
            assert.deepStrictEqual(session.participant, { id: `${guestPrefix}:1`, kind: 'human' }, 'the first use is guest number 1')
            const replay = yield* post({
              url: `${running.url}/web/login`,
              body: JSON.stringify({ code }),
              headers: { origin: running.url, 'content-type': 'application/json' },
            })
            assert.strictEqual(replay.status, 401, 'the link signs in one browser')

            yield* Effect.scoped(
              Effect.gen(function* () {
                const client = yield* connect(running.wsUrl, { token: session.token })
                assert.strictEqual(client.participant.id, `${guestPrefix}:1`)
                assert.strictEqual((yield* client.invoke(threadsGet, { thread: invited.id })).id, invited.id)
                const sent = yield* client.invoke(messagesSend, { thread: invited.id, parts: [{ _tag: 'Text', text: 'joined' }] })
                assert.strictEqual(sent.thread, invited.id)
              }),
            )
          }).pipe(Effect.provide(serverLayer(dirs.home)))
        }).pipe(Effect.scoped),
      // A full runtime boot, the members and web-app migrations, a bind, a login round trip and a WebSocket call.
      15_000,
    )
  })
})
