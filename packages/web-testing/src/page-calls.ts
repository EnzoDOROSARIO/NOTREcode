import { framesOf } from '@notrecode/transport/frames'
import type { Page, WebSocketRoute } from '@playwright/test'
import { Effect, Option, Schedule, Schema } from 'effect'

const decodeJoined = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ _tag: Schema.Literal('Joined'), id: Schema.String, calls: Schema.Array(Schema.Json) })),
)

/** The calls one message of the page carries, each as the text it has when it leaves alone. */
export const callsOf = (message: string | Buffer): ReadonlyArray<string> =>
  Option.match(decodeJoined(String(message)), {
    onNone: () => [String(message)],
    onSome: joined => joined.calls.map(call => JSON.stringify(call)),
  })

/**
 * `route.onMessage` for a test that holds, drops or changes single calls: the page sends its reads joined, so a test that
 * looked for one in the message's text would act on every call beside it. Each call arrives here as a message of its own,
 * and the page hears that its joined message was taken, whatever the test does with the calls.
 */
export const onCalls = (route: WebSocketRoute, handle: (message: string | Buffer) => void): void =>
  route.onMessage(message => {
    const joined = decodeJoined(String(message))
    if (Option.isNone(joined)) return handle(message)
    for (const call of callsOf(message)) handle(call)
    route.send(JSON.stringify({ _tag: 'Taken', id: joined.value.id }))
  })

/** One call the page makes; the page sends several in one message, and each counts. */
const decodeCall = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ _tag: Schema.Literals(['Invoke', 'Stream']), id: Schema.String, operation: Schema.String, input: Schema.Unknown })),
)
const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ id: Schema.String, _tag: Schema.String })))
const utf8 = new TextEncoder()

export interface Sent {
  readonly id: string
  readonly operation: string
  /** Its input as text: the same call made twice has the same. */
  readonly input: string
  readonly at: number
}

/** Call ids start over on a new socket. Keep only the sizes of selected replies, never their contents. */
export const replySizes = (measure?: (operation: string) => boolean) => {
  const calls = new Map<string, Sent>()
  const received: Array<{ readonly call: Sent; readonly kind: string; readonly bytes: number }> = []
  return {
    received,
    sent: (call: Sent) => void calls.set(call.id, call),
    answered: (frame: string) => {
      const answer = Option.getOrUndefined(decodeAnswer(frame))
      if (answer === undefined) return
      const call = calls.get(answer.id)
      if (call !== undefined && measure?.(call.operation)) received.push({ call, kind: answer._tag, bytes: utf8.encode(frame).byteLength })
      return call?.operation
    },
  }
}

/** The page's connection: hold selected answers until release and optionally count individual UTF-8 frames before compression. */
export const watchesCalls = Effect.fn('page calls watch')(function* (page: Page, measure?: (operation: string) => boolean) {
  const sent: Array<Sent> = []
  const sockets: Array<ReturnType<typeof replySizes>> = []
  const kept: Array<() => void> = []
  let held: (operation: string) => boolean = () => false
  yield* Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      ws => {
        const server = ws.connectToServer()
        const replies = replySizes(measure)
        sockets.push(replies)
        ws.onMessage(message => {
          const calls = callsOf(message).flatMap(text => Option.toArray(decodeCall(text)))
          for (const call of calls) {
            const request = { id: call.id, operation: call.operation, input: JSON.stringify(call.input) ?? '', at: performance.now() }
            sent.push(request)
            replies.sent(request)
          }
          server.send(message)
        })
        onFrames(server, message => {
          const operation = replies.answered(message)
          if (operation !== undefined && held(operation)) kept.push(() => ws.send(message))
          else ws.send(message)
        })
      },
    ),
  )
  /** The page sent something, and nothing more for half a second. */
  const quiet = Effect.sync(() => performance.now() - (sent.at(-1)?.at ?? Number.POSITIVE_INFINITY) > 500).pipe(
    Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: still => still }),
  )

  return {
    sent,
    received: () => sockets.flatMap(socket => socket.received),
    quiet,
    hold: (operations: (operation: string) => boolean) => void (held = operations),
    /** How many answers wait for `release`: each of their calls has ended on the server. */
    keptBack: () => kept.length,
    release: () => {
      held = () => false
      for (const send of kept.splice(0)) send()
    },
  }
})

/**
 * `server.onMessage` for a test that reads, holds or drops single answers: the server joins frames it sends close
 * together, so one message may carry an answer behind the updates of other streams. Each frame arrives here on its own.
 */
export const onFrames = (server: Pick<WebSocketRoute, 'onMessage'>, handle: (frame: string) => void): void =>
  server.onMessage(message => {
    for (const frame of framesOf(String(message))) handle(frame)
  })
