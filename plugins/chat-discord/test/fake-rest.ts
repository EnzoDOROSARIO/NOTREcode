import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { Effect, Layer, Option, Queue, Redacted } from 'effect'
import { FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { makeDiscordRest } from '../src/rest.ts'

export interface Call {
  readonly method: string
  readonly path: string
  readonly authorization: string | undefined
  readonly body: unknown
}

/** One channel's messages as Discord keeps them: shared by every server a test starts on the same bot. */
export interface FakeChannel {
  /** The configured channel the lock lives in; other channels' messages are answered from the script as before. */
  readonly id: string
  readonly messages: Array<{ id: string; author: { id: string }; content: string; pinned?: boolean }>
}

export const fakeChannel = (): FakeChannel => ({ id: 'channel-1', messages: [] })

/** The bot user every fake answers `/users/@me` with. */
export const fakeBotId = 'bot-1'

/** A NOTREcode server as the single-listener lock names it. */
export const testInstance = (home = '/scratch/a', host = 'test-host') => ({ host, home, id: `${home}-pid` })

const messagePath = /^\/channels\/([^/]+)\/messages(?:\/([^/]+))?$/u
const pinPath = /^\/channels\/([^/]+)\/messages\/pins(?:\/([^/]+))?$/u

/** Discord's largest page: a channel read returns only its newest hundred messages. */
const recentWindow = 100

/** The lock's traffic: the bot's own user and one channel's messages, answered from `channel` and never recorded. */
const answerChannel = (input: { readonly channel: FakeChannel; readonly method: string; readonly path: string; readonly body: unknown }) => {
  if (input.path === '/users/@me') return { status: 200, body: { id: fakeBotId } }
  const pins = pinPath.exec(input.path)
  if (pins !== null && pins[1] === input.channel.id) {
    if (pins[2] === undefined)
      return { status: 200, body: { items: input.channel.messages.filter(message => message.pinned === true).map(message => ({ message })), has_more: false } }
    const pinned = input.channel.messages.find(message => message.id === pins[2])
    if (pinned === undefined) return { status: 404, body: { code: 10008, message: 'Unknown Message' } }
    pinned.pinned = true
    return { status: 204, body: {} }
  }
  const match = messagePath.exec(input.path)
  if (match === null || match[1] !== input.channel.id) return undefined
  const messageId = match[2]
  const content = typeof input.body === 'object' && input.body !== null && 'content' in input.body ? String(input.body.content) : ''
  if (messageId === undefined && input.method === 'GET') return { status: 200, body: [...input.channel.messages].reverse().slice(0, recentWindow) }
  if (messageId === undefined && input.method === 'POST') {
    // Snowflakes grow with time and keep one length here, so the later post sorts after.
    const message = { id: String(1_000_000 + input.channel.messages.length + 1), author: { id: fakeBotId }, content }
    input.channel.messages.push(message)
    return { status: 200, body: message }
  }
  const index = input.channel.messages.findIndex(message => message.id === messageId)
  if (index === -1) return { status: 404, body: { code: 10008, message: 'Unknown Message' } }
  if (input.method === 'GET') return { status: 200, body: input.channel.messages[index] ?? {} }
  if (input.method === 'PATCH') {
    const message = input.channel.messages[index]
    if (message !== undefined) message.content = content
    return { status: 200, body: message ?? {} }
  }
  if (input.method === 'DELETE') {
    input.channel.messages.splice(index, 1)
    return { status: 204, body: {} }
  }
  return undefined
}

/**
 * Discord's REST API on a loopback socket: it records each call and answers from a script (a status and a body per call,
 * then 200 with a fresh id). Nothing leaves the machine.
 */
export const fakeDiscord = (script: ReadonlyArray<{ readonly status: number; readonly body: object }>, channel?: FakeChannel) =>
  Effect.gen(function* () {
    const calls: Array<Call> = []
    const pending: Array<{ readonly status: number; readonly body: object }> = []
    const arrived = yield* Queue.unbounded<Call>()
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const baseUrl = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const url = new URL(request.url, 'http://fixture')
          const call = {
            method: request.method,
            path: `${url.pathname}${url.search}`,
            authorization: request.headers.authorization,
            body: Option.getOrUndefined(yield* Effect.option(request.json)),
          }
          const locked = channel === undefined ? undefined : answerChannel({ channel, method: call.method, path: url.pathname, body: call.body })
          if (locked !== undefined)
            return HttpServerResponse.setHeader(
              locked.status === 204 ? HttpServerResponse.empty({ status: 204 }) : HttpServerResponse.jsonUnsafe(locked.body, { status: locked.status }),
              'connection',
              'close',
            )
          calls.push(call)
          yield* Queue.offer(arrived, call)

          const answer = pending.shift() ?? script[calls.length - 1] ?? { status: 200, body: { id: `id-${calls.length}` } }
          return HttpServerResponse.setHeader(HttpServerResponse.jsonUnsafe(answer.body, { status: answer.status }), 'connection', 'close')
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))
    const rest = yield* makeDiscordRest({ token: Redacted.make('test-bot-token'), baseUrl }).pipe(Effect.provide(FetchHttpClient.layer))

    return {
      rest,
      channel,
      calls,
      baseUrl,
      /** The answer to the next call, whatever the script says. */
      respondNext: (answer: { readonly status: number; readonly body: object }) => pending.push(answer),
      nextCall: Queue.take(arrived).pipe(Effect.timeout('4 seconds')),
    }
  })
