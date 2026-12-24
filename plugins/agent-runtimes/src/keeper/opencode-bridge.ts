import { LaunchPriority } from '@notrecode/host'
import { Deferred, Duration, Effect, Option, Queue, Schedule, Schema, Stream } from 'effect'
import { Sse } from 'effect/encoding'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { ChildProcessSpawner } from 'effect/process'

/**
 * OpenCode's own server beside its one-turn CLI (`opencode serve --stdio`, then `opencode run --server <url>`), so a
 * person's message reaches the turn while it runs. The keeper owns both: `run --standalone` starts the same server and
 * tells nobody its address.
 *
 * It speaks the lines NOTREcode already writes to a warm Claude Code (`steerInput`, `backgroundInput`, `interruptInput`)
 * and prints the ones that CLI answers with, so one tracker, one "makes way" and one "Send now" serve both. The address
 * and the password stay in this process and the CLI's environment: neither is logged, recorded or spooled.
 */

/** How long OpenCode's server may take to say where it listens; past it the CLI starts its own, and no message joins the turn. */
const startsWithin = Duration.seconds(30)
/** How long one request to the server may take: it runs on this machine and answers from memory. */
const answersWithin = Duration.seconds(10)
/**
 * How long a call may take to end once OpenCode was asked to move it: under the time a press waits for the answer
 * (`ClaudeSessions.moveCommand`), which stops the turn when nothing moved.
 */
const movesWithin = Duration.millis(400)
/** How long the last events may take to arrive after the CLI ended. */
const settlesWithin = Duration.seconds(1)
/** How long the CLI has to leave after the session came to rest: one still there waits for a background command. */
const leavesWithin = Duration.seconds(1)

const Ready = Schema.fromJsonString(Schema.Struct({ url: Schema.String }))

/** What a server writes to the turn: a message, or an ask about the turn itself. */
const decodeWritten = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({
        type: Schema.Literal('user'),
        uuid: Schema.String,
        message: Schema.Struct({
          content: Schema.Array(
            Schema.Union([
              Schema.Struct({ type: Schema.Literal('text'), text: Schema.String }),
              Schema.Struct({ type: Schema.Literal('image'), source: Schema.Struct({ media_type: Schema.String, data: Schema.String }) }),
            ]),
          ),
        }),
      }),
      Schema.Struct({
        type: Schema.Literal('control_request'),
        request_id: Schema.String,
        request: Schema.Struct({ subtype: Schema.String, message_uuid: Schema.optionalKey(Schema.String) }),
      }),
    ]),
  ),
)

const eventTypes = [
  'session.inbox.delivered',
  'session.execution.started',
  'session.execution.succeeded',
  'session.execution.failed',
  'session.execution.interrupted',
  'session.tool.called',
  'session.tool.success',
  'session.tool.failed',
] as const

const decodeEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      data: Schema.Struct({ sessionID: Schema.optionalKey(Schema.String), inboxID: Schema.optionalKey(Schema.String), id: Schema.optionalKey(Schema.String) }),
    }),
  ),
)

const decodeCliLine = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ type: Schema.String, sessionID: Schema.optionalKey(Schema.String) })))

interface Picture {
  readonly mediaType: string
  readonly base64: string
}

/** A message a person sent into the turn: `waits` here, `posted` to OpenCode's inbox, `read` by the model, or `answered`. */
interface Joined {
  readonly uuid: string
  readonly text: string
  readonly pictures: ReadonlyArray<Picture>
  state: 'waits' | 'posted' | 'read' | 'answered'
}

/** The name a message has in OpenCode. Made from its own id, so one posted twice is still one message there. */
const inboxIdOf = (uuid: string) => `msg_${uuid.replaceAll('-', '')}`

export interface OpenCodeBridge {
  /** Where the CLI finds the server, and what lets it in; null when none runs and the CLI starts its own. */
  readonly server: { readonly url: string; readonly password: string } | null
  /** What a server wrote to the turn, in order. */
  readonly write: (text: string) => Effect.Effect<void>
  /** One line the CLI printed. False for an error line after a person's "Send now": `settle` prints it when the turn did fail. */
  readonly heard: (line: string) => boolean
  /**
   * The CLI ended. The messages it never read, for the CLI that goes on with them, or none; and whether the end is a good
   * one although the CLI exited 1: OpenCode reports the stop a person asked for as the turn's failure.
   */
  readonly settle: (ended: { readonly exitCode: number | null; readonly goesOn: boolean }) => Effect.Effect<{
    readonly unread: ReadonlyArray<Pick<Joined, 'uuid' | 'text' | 'pictures'>>
    readonly sessionId: string | null
    readonly succeeded: boolean
  }>
  /** Reports every message read as answered: the last CLI of the turn ended. */
  readonly end: Effect.Effect<void>
}

interface ServerLaunch {
  readonly launch: Pick<Parameters<typeof LaunchPriority.launch>[0], 'priority' | 'binary' | 'args'>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
}

/** Starts the server; null when it does not come up. */
const startServer = Effect.fn('opencode server start')(
  function* (options: ServerLaunch) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const password = `${globalThis.crypto.randomUUID()}${globalThis.crypto.randomUUID()}`
    // The server ends when this pipe closes, so one whose keeper was killed does not stay behind.
    const server = yield* spawner.spawn(
      yield* LaunchPriority.launch({
        ...options.launch,
        options: {
          cwd: options.cwd,
          env: { ...options.env, OPENCODE_PASSWORD: password },
          extendEnv: false,
          stdin: 'pipe',
          stdout: 'pipe',
          stderr: 'ignore',
          forceKillAfter: '3 seconds',
        },
      }),
    )
    const ready = yield* Deferred.make<string>()
    const closed = yield* Deferred.make<void>()
    // Read to its end: a server whose output nobody drains fails on its next write.
    yield* server.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach(line => Deferred.succeed(ready, line)),
      Effect.ignore,
      Effect.andThen(Deferred.succeed(closed, undefined)),
      Effect.forkScoped,
    )
    const line = yield* Effect.raceFirst(Effect.map(Deferred.await(ready), Option.some), Effect.as(Deferred.await(closed), Option.none<string>())).pipe(
      Effect.timeoutOption(startsWithin),
      Effect.map(Option.flatten),
    )
    const address = Option.flatMap(line, text => Schema.decodeUnknownOption(Ready)(text))

    return Option.getOrNull(Option.map(address, ready => ({ url: ready.url.replace(/\/+$/, ''), password })))
  },
  Effect.catchCause(cause => Effect.as(Effect.logWarning('OpenCode’s server could not start beside its CLI', { cause: String(cause) }), null)),
)

/**
 * The arguments of the CLI that goes on with a turn: the first one's, on the session it left, with the pictures of the
 * messages it now asks instead of the ones it was started with.
 */
export const goOnArgs = (args: ReadonlyArray<string>, next: { readonly sessionId: string | null; readonly files: ReadonlyArray<string> }) => [
  ...args.filter((arg, index) => !['--session', '--file'].includes(arg) && !['--session', '--file'].includes(args[index - 1] ?? '')),
  ...(next.sessionId === null ? [] : ['--session', next.sessionId]),
  ...next.files.flatMap(file => ['--file', file]),
]

/**
 * With no server (it could not start) the CLI runs with its own, as before: a message then waits here for the CLI's end,
 * and the CLI that goes on asks it.
 */
export const openOpenCodeBridge = Effect.fn('opencode bridge open')(function* (
  options: ServerLaunch & {
    readonly sessionId: string | null
    /** Adds lines to the CLI's own: they are kept, numbered and replayed like them. */
    readonly print: (lines: ReadonlyArray<string>) => Effect.Effect<void>
  },
) {
  const scope = yield* Effect.scope
  const client = yield* HttpClient.HttpClient
  const server = yield* startServer(options)
  if (server === null) yield* Effect.logWarning('no OpenCode server beside this CLI: a message sent during the turn waits for its end')
  const { url, password } = server ?? { url: '', password: '' }
  const authorized = HttpClientRequest.basicAuth('opencode', password)
  /** One request: its response, or none when the server refused it, did not answer in time or is gone. */
  const ask = (request: HttpClientRequest.HttpClientRequest) =>
    server === null
      ? Effect.succeedNone
      : client.execute(authorized(request)).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk), Effect.scoped, Effect.timeout(answersWithin), Effect.option)

  /** Everything that talks to OpenCode, one after the other: a message goes in before the stop that lets it through. */
  const work = yield* Queue.unbounded<Effect.Effect<void>>()
  const listening = yield* Deferred.make<void>()
  let sessionId = options.sessionId
  /** The CLI printed its first line: its own prompt is in the session, and the session has a name. */
  const spoke = yield* Deferred.make<void>()
  const joined = new Map<string, Joined>()
  /** The calls the turn is in, by OpenCode's id for them. */
  const calls = new Set<string>()
  const callEnds = new Set<Deferred.Deferred<void>>()
  /** Whether the session runs an execution now. */
  let executing = false
  /**
   * Whether a message is held here. Before the CLI's own prompt is in, OpenCode would answer the message as a turn the
   * CLI does not print; after an execution ended the CLI may be leaving, with the same effect.
   */
  let holding = true
  /** A person's "Send now" stopped the turn, and how its last execution ended. */
  let stopped = false
  /** The error lines of a stopped turn: only how the turn ended says whether they are its failure (`settle`). */
  const withheld: Array<string> = []
  let lastEnd: string | undefined
  /** The CLI ended and no other took its place yet. */
  let left = false

  const session = (path: string) => `${url}/api/session/${encodeURIComponent(sessionId ?? '')}${path}`
  const started = (uuid: string) => JSON.stringify({ type: 'command_lifecycle', command_uuid: uuid, state: 'started' })
  const answerTo = (requestId: string, subtype: 'success' | 'error', response: { readonly cancelled?: boolean } = {}) =>
    JSON.stringify({ type: 'control_response', response: { subtype, request_id: requestId, response } })
  const answeredNow = Effect.suspend(() => {
    const read = [...joined.values()].filter(message => message.state === 'read')
    for (const message of read) message.state = 'answered'

    return read.length === 0 ? Effect.void : options.print([JSON.stringify({ type: 'result', user_message_uuids: read.map(message => message.uuid) })])
  })

  /** Hands over every message that waits, oldest first, while an execution is there to read it. */
  const postWaiting = Effect.suspend(() =>
    Effect.forEach(
      [...joined.values()].filter(message => message.state === 'waits'),
      message =>
        Effect.suspend(() => {
          if (holding || sessionId === null) return Effect.void
          message.state = 'posted'
          return ask(
            HttpClientRequest.post(session('/prompt')).pipe(
              HttpClientRequest.bodyJsonUnsafe({
                id: inboxIdOf(message.uuid),
                text: message.text,
                files: message.pictures.map(picture => ({ uri: `data:${picture.mediaType};base64,${picture.base64}` })),
                delivery: 'steer',
              }),
            ),
          ).pipe(
            Effect.map(answer => {
              // Its delivery may have been heard before this answer. One the server did not take waits for the CLI's end.
              if (Option.isNone(answer) && message.state === 'posted') message.state = 'waits'
            }),
          )
        }),
      { discard: true },
    ),
  )

  const letIn = Effect.suspend(() => {
    if (server === null) return Effect.void
    holding = false
    return Effect.asVoid(Queue.offer(work, postWaiting))
  })

  const onEvent = (data: string) =>
    Effect.suspend(() => {
      const event = Option.getOrUndefined(decodeEvent(data))
      if (event === undefined || sessionId === null || event.data.sessionID !== sessionId) return Effect.void
      if (event.type === 'session.inbox.delivered') {
        const message = [...joined.values()].find(each => inboxIdOf(each.uuid) === event.data.inboxID)
        if (message === undefined || message.state === 'read' || message.state === 'answered') return Effect.void
        message.state = 'read'
        return options.print([started(message.uuid)])
      }
      if (event.type === 'session.tool.called' && event.data.id !== undefined) calls.add(event.data.id)
      if ((event.type === 'session.tool.success' || event.type === 'session.tool.failed') && event.data.id !== undefined && calls.delete(event.data.id))
        return Effect.forEach([...callEnds], end => Deferred.succeed(end, undefined), { discard: true })
      if (event.type === 'session.execution.started') {
        executing = true
        return letIn
      }
      if (event.type.startsWith('session.execution.')) {
        executing = false
        holding = true
        lastEnd = event.type
        calls.clear()
        // A CLI that waits for a background command stays for as long as it runs: a message must not wait with it.
        return Effect.andThen(
          answeredNow,
          Effect.forkIn(
            Effect.andThen(
              Effect.sleep(leavesWithin),
              Effect.suspend(() => (left ? Effect.void : letIn)),
            ),
            scope,
          ),
        )
      }
      return Effect.void
    })

  yield* Stream.fromQueue(work).pipe(
    Stream.runForEach(each => each),
    Effect.forkScoped,
  )

  const moveCommand = Effect.fnUntraced(function* (requestId: string) {
    const ended = yield* Deferred.make<void>()
    const busy = calls.size > 0
    callEnds.add(ended)
    const asked = yield* ask(HttpClientRequest.post(session('/background')))
    // OpenCode does not say whether it moved anything: a call that was running and ends at once did.
    const moved = busy && Option.isSome(asked) && Option.isSome(yield* Effect.timeoutOption(Deferred.await(ended), movesWithin))
    callEnds.delete(ended)
    yield* options.print([
      ...(moved ? [JSON.stringify({ type: 'system', subtype: 'task_updated', task_id: requestId, patch: { is_backgrounded: true } })] : []),
      answerTo(requestId, Option.isSome(asked) ? 'success' : 'error'),
    ])
  })

  const control = (request: { readonly request_id: string; readonly request: { readonly subtype: string; readonly message_uuid?: string } }) =>
    Effect.gen(function* () {
      const { subtype, message_uuid: uuid } = request.request
      if (subtype === 'cancel_async_message') {
        const state = uuid === undefined ? undefined : joined.get(uuid)?.state
        const read = state === 'read' || state === 'answered'
        // One still waiting stays in the inbox: the stop that follows lets it through, and taking it out first would
        // leave the session with nothing to do, so the CLI would end before the message came back.
        return yield* options.print([answerTo(request.request_id, read ? 'success' : 'error', read ? { cancelled: false } : {})])
      }
      if (sessionId === null) return yield* options.print([answerTo(request.request_id, 'error')])
      if (subtype === 'background_tasks') return yield* moveCommand(request.request_id)
      if (subtype !== 'interrupt') return yield* options.print([answerTo(request.request_id, 'error')])
      // With no message in the inbox there is nothing to go on with: the stop would end the turn instead.
      const waits = [...joined.values()].some(message => message.state === 'posted')
      if (!waits) return yield* options.print([answerTo(request.request_id, 'error')])
      stopped = true
      const asked = yield* ask(HttpClientRequest.post(session('/interrupt')).pipe(HttpClientRequest.setUrlParam('resume', 'true')))

      return yield* options.print([answerTo(request.request_id, Option.isSome(asked) ? 'success' : 'error')])
    })

  const heardEvents = client.execute(authorized(HttpClientRequest.get(`${url}/api/event?${eventTypes.map(type => `types=${type}`).join('&')}`))).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(response => {
      const events: Array<string> = []
      const parser = Sse.makeParser(event => {
        if (event._tag === 'Event' && event.data !== '') events.push(event.data)
      })
      return response.stream.pipe(
        Stream.decodeText(),
        Stream.flatMap(chunk => {
          parser.feed(chunk)
          return Stream.fromIterable(events.splice(0))
        }),
        Stream.runForEach(data => Effect.andThen(Deferred.succeed(listening, undefined), onEvent(data))),
      )
    }),
    Effect.scoped,
  )
  if (server !== null) {
    yield* heardEvents.pipe(Effect.ignore, Effect.repeat(Schedule.spaced('250 millis')), Effect.forkScoped)
    // Before the CLI starts, so its first execution is heard.
    yield* Effect.timeoutOption(Deferred.await(listening), answersWithin)
  }

  const bridge: OpenCodeBridge = {
    server,
    write: text =>
      Effect.gen(function* () {
        const written = text.split('\n').flatMap(each => Option.toArray(decodeWritten(each)))
        for (const each of written) {
          if (each.type !== 'user' || joined.has(each.uuid)) continue
          joined.set(each.uuid, {
            uuid: each.uuid,
            text: each.message.content.flatMap(part => (part.type === 'text' ? [part.text] : [])).join('\n\n'),
            pictures: each.message.content.flatMap(part => (part.type === 'image' ? [{ mediaType: part.source.media_type, base64: part.source.data }] : [])),
            state: 'waits',
          })
        }
        yield* Queue.offer(work, postWaiting)
        // The message first, whatever the order it was written in: the stop lets through what the inbox holds.
        yield* Effect.forEach(written, each => (each.type === 'control_request' ? Queue.offer(work, control(each)) : Effect.void), { discard: true })
      }),
    heard: text => {
      const printed = Option.getOrUndefined(decodeCliLine(text))
      if (printed === undefined) return true
      sessionId ??= printed.sessionID ?? null
      if (sessionId !== null) Deferred.doneUnsafe(spoke, Effect.void)

      if (printed.type !== 'error' || !stopped) return true
      withheld.push(text)

      return false
    },
    settle: ({ exitCode, goesOn }) =>
      Effect.gen(function* () {
        left = true
        holding = true
        // The work under way ends first, so a message being posted has its answer.
        const idle = yield* Deferred.make<void>()
        yield* Queue.offer(work, Effect.asVoid(Deferred.succeed(idle, undefined)))
        yield* Effect.timeoutOption(Deferred.await(idle), answersWithin)
        const posted = () => [...joined.values()].filter(message => message.state === 'posted')
        // The events of the turn's last moment may still be on their way.
        if (posted().length > 0)
          yield* Effect.sync(() => posted().length === 0).pipe(
            Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: none => none }),
            Effect.timeoutOption(settlesWithin),
          )
        // How the turn ended is an event, and the CLI's end may be seen first.
        if (stopped && exitCode === 1)
          yield* Effect.sync(() => lastEnd === 'session.execution.succeeded').pipe(
            Effect.repeat({ schedule: Schedule.spaced('50 millis'), until: ended => ended }),
            Effect.timeoutOption(settlesWithin),
          )
        const succeeded = exitCode === 0 || (exitCode === 1 && stopped && lastEnd === 'session.execution.succeeded')
        const errors = withheld.splice(0)
        if (!succeeded && errors.length > 0) yield* options.print(errors)
        // Taken back whatever comes next: OpenCode keeps its inbox on disk and would answer them in a later turn.
        yield* Effect.forEach(posted(), message => ask(HttpClientRequest.delete(session(`/inbox/${inboxIdOf(message.uuid)}`))), { discard: true })
        // One that OpenCode began to answer after the CLI left has nobody to print it: the next CLI asks it instead.
        const unread = [...joined.values()].filter(
          message => message.state === 'waits' || message.state === 'posted' || (executing && message.state === 'read'),
        )
        if (!succeeded || !goesOn || unread.length === 0) return { unread: [], sessionId, succeeded }
        if (executing) yield* ask(HttpClientRequest.post(session('/interrupt')))
        const unheard = unread.filter(message => message.state !== 'read')
        for (const message of unread) message.state = 'read'
        stopped = false
        left = false
        yield* options.print(unheard.map(message => started(message.uuid)))

        return { unread, sessionId, succeeded }
      }),
    end: answeredNow,
  }
  yield* Deferred.await(spoke).pipe(
    // An execution that already ended by then decides for itself when a message may go in.
    Effect.andThen(Effect.suspend(() => (lastEnd === undefined ? letIn : Effect.void))),
    Effect.forkScoped,
  )

  return bridge
})
