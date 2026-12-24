import type { WebSocketRoute } from '@playwright/test'
import { Option, Schema } from 'effect'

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
