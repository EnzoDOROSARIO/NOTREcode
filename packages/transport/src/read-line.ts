import { Deferred, type Duration, Effect, Latch, type Scope } from 'effect'
import type { Disconnected } from './errors.ts'
import { joinedEnvelope } from './protocol.ts'

/** The most text one joined message carries, so one message never holds the connection for long. */
const joinedChars = 64 * 1024

/**
 * How a call leaves the page. `feed` and `read` wait for the line; `now` is a read somebody looks at; `change` is a call
 * that changes something, or whose effect the client does not know.
 */
export type Departure = 'feed' | 'read' | 'now' | 'change'

export interface ReadLine {
  /** Takes a call's frame: into the line, or out at once, never ahead of a call whose order it depends on. */
  readonly depart: (call: { readonly id: string; readonly text: string; readonly departure: Departure }) => Effect.Effect<void, Disconnected>
  /** Takes a call that has not left out of the line; `false` when it left already, so the server has to hear of it. */
  readonly withdraw: (id: string) => boolean
  /** The server started every call of this message. */
  readonly taken: (message: string) => void
}

/** Makes the line of one connection. `maxChars` is the most text the server takes in one message. */
export type MakeReadLine = (options: {
  readonly write: (text: string) => Effect.Effect<void, Disconnected>
  readonly maxChars: number
  readonly grace: Duration.Input
}) => Effect.Effect<ReadLine, never, Scope.Scope>

/**
 * The calls one connection sends joined, one message under way at a time: a server reads a page's hundred small
 * messages one by one between its other work, so a message page behind them waited for seconds (2026-12-24: 0.3–6.7 s
 * before the server began to read it). The next message leaves once the server says it `Taken` the last one, or after
 * `grace` without that word. A line lives and ends with its connection: what the drop left unanswered is asked again by
 * the client's own rules, and nothing here ever sends a call twice.
 */
export const makeReadLine: MakeReadLine = Effect.fnUntraced(function* (options) {
  const limit = Math.min(joinedChars, options.maxChars)
  const waiting = new Map<string, { readonly text: string; readonly feed: boolean }>()
  const filled = yield* Latch.make(false)
  const untaken = new Map<string, Deferred.Deferred<void>>()
  // Messages not taken yet that hold a feed or a change, and those that hold a change: a later change follows the first,
  // a later read the second, so a feed opened before a change hears of it and a read asked after one sees it.
  const beforeChange = new Set<string>()
  const beforeRead = new Set<string>()
  let messages = 0

  const send = (calls: ReadonlyArray<string>, holds: { readonly feed: boolean; readonly change: boolean }) =>
    Effect.suspend(() => {
      const id = `j${++messages}`
      const taken = Deferred.makeUnsafe<void>()
      untaken.set(id, taken)
      if (holds.feed || holds.change) beforeChange.add(id)
      if (holds.change) beforeRead.add(id)
      return Effect.as(options.write(`{"_tag":"Joined","id":"${id}","calls":[${calls.join(',')}]}`), taken)
    })

  /** The oldest waiting calls that fit one message, at least one; only the feeds with `feeds`. */
  const next = (feeds: boolean) => {
    const calls: Array<string> = []
    let feed = false
    let chars = joinedEnvelope
    for (const [id, call] of waiting) {
      if (feeds && !call.feed) continue
      if (calls.length > 0 && chars + call.text.length + 1 > limit) break
      chars += call.text.length + 1
      feed ||= call.feed
      calls.push(call.text)
      waiting.delete(id)
    }
    return { calls, feed }
  }

  // Not interruptible: the feeds it takes out of the line belong to callers that did not give up.
  const changeAfterFeeds = (text: string) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        for (let feeds = next(true); feeds.calls.length > 0; feeds = next(true)) yield* send(feeds.calls, { feed: true, change: false })
        yield* send([text], { feed: false, change: true })
      }),
    )

  yield* filled.await.pipe(
    Effect.andThen(
      Effect.suspend(() => {
        const { calls, feed } = next(false)
        if (waiting.size === 0) filled.closeUnsafe()
        return calls.length === 0
          ? Effect.void
          : Effect.flatMap(send(calls, { feed, change: false }), taken => Effect.timeoutOption(Deferred.await(taken), options.grace))
      }),
    ),
    // oxlint-disable-next-line effect-antislop/no-silent-error-swallow -- the drop ends this connection, and with it the line and every call in it
    Effect.catchTag('Disconnected', () => Effect.void),
    Effect.forever,
    Effect.forkScoped,
  )

  return {
    depart: ({ id, text, departure }) =>
      Effect.suspend(() => {
        if (departure === 'feed' || departure === 'read') {
          waiting.set(id, { text, feed: departure === 'feed' })
          filled.openUnsafe()
          return Effect.void
        }
        if (departure === 'now') return beforeRead.size === 0 ? options.write(text) : Effect.asVoid(send([text], { feed: false, change: false }))
        const free = beforeChange.size === 0 && !Array.from(waiting.values()).some(call => call.feed)
        return free ? options.write(text) : changeAfterFeeds(text)
      }),
    withdraw: id => waiting.delete(id),
    taken: message => {
      const taken = untaken.get(message)
      untaken.delete(message)
      beforeChange.delete(message)
      beforeRead.delete(message)
      if (taken !== undefined) Deferred.doneUnsafe(taken, Effect.void)
    },
  }
})
