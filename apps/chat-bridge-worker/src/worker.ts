import type { Request as WorkerRequest, Response as WorkerResponse } from '@cloudflare/workers-types'
import { Clock, Effect, Layer, ManagedRuntime } from 'effect'
import { SecureRandom, Signature } from 'effect/crypto'
import { verifyInteraction } from './interactions.ts'
import type { ChatBridgeEnv } from './object.ts'
import { sameSecret } from './secret.ts'

export { ChatBridgeObject } from './object.ts'

declare const Response: typeof WorkerResponse

/** Where Discord posts interactions: the application's "Interactions Endpoint URL" is `https://<worker>/discord/interactions`. */
const interactionsPath = '/discord/interactions'

/** The one object every request of this bot reaches. */
const objectName = 'bot'

const runtime = ManagedRuntime.make(Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)))

const forward = (env: ChatBridgeEnv, request: WorkerRequest, path: string, init?: { readonly method: string; readonly body: string }) => {
  const url = new URL(request.url)
  url.pathname = path
  const stub = env.BRIDGE.get(env.BRIDGE.idFromName(objectName))
  // A socket upgrade reaches the object with the headers it arrived with (`Upgrade` and the WebSocket key).
  return stub.fetch(url.toString(), init === undefined ? { method: request.method, headers: request.headers } : { method: init.method, body: init.body })
}

const bearer = (request: WorkerRequest) => {
  const header = request.headers.get('authorization')
  return header?.startsWith('Bearer ') === true ? header.slice('Bearer '.length) : undefined
}

export default {
  fetch: async (request: WorkerRequest, env: ChatBridgeEnv): Promise<WorkerResponse> => {
    const url = new URL(request.url)
    if (url.pathname === '/health') return Response.json({ ok: true })
    if (url.pathname === interactionsPath && request.method === 'POST') {
      const publicKey = env.DISCORD_PUBLIC_KEY
      if (publicKey === undefined || publicKey === '') return Response.json({ message: 'set DISCORD_PUBLIC_KEY (the application public key)' }, { status: 503 })
      const body = await request.text()
      const signed = await runtime.runPromise(
        Effect.flatMap(Clock.currentTimeMillis, nowMs =>
          verifyInteraction({
            publicKey,
            signature: request.headers.get('x-signature-ed25519'),
            timestamp: request.headers.get('x-signature-timestamp'),
            body,
            nowMs,
          }),
        ),
      )
      if (!signed) return new Response('invalid request signature', { status: 401 })
      return forward(env, request, '/interactions', { method: 'POST', body })
    }
    // The socket authenticates with its first frame (a WebSocket client cannot always set headers); HTTP calls here.
    if (url.pathname === '/relay/socket') return forward(env, request, '/relay/socket')
    if (url.pathname.startsWith('/relay')) {
      const expected = env.RELAY_TOKEN
      const given = bearer(request)
      if (expected === undefined || given === undefined || !(await sameSecret(given, expected)))
        return Response.json({ message: 'send `Authorization: Bearer <RELAY_TOKEN>`' }, { status: 401 })
      return request.method === 'GET'
        ? forward(env, request, url.pathname)
        : forward(env, request, url.pathname, { method: request.method, body: await request.text() })
    }
    return Response.json({ message: 'not found' }, { status: 404 })
  },
}
