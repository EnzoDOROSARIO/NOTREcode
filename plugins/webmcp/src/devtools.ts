import { Effect, Option, Schema, Semaphore } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { Socket } from 'effect/socket'
import { PageUnavailable, type PageTarget } from './contracts.ts'
import type { Evaluates } from './driver.ts'

/**
 * A diagnostic Chrome DevTools Protocol client for dev scripts and tests: no operation, CLI flag or setting reaches it.
 * Only `Runtime.evaluate` is used, with the functions `@notrecode/webmcp/driver` already sends a Playwright page, so the
 * driver runs unchanged over CDP.
 *
 * Chrome must be started with `--remote-debugging-port=<port>` and, for native WebMCP, `--enable-blink-features=WebMCP`.
 * The endpoint is `http://127.0.0.1:<port>`; its `/json/list` names the open pages.
 */

/** One open page as `/json/list` reports it. */
interface DevtoolsTarget extends PageTarget {
  readonly webSocketDebuggerUrl: string
}

const timeoutHint =
  'Start Chrome with --remote-debugging-port=9222 and give this diagnostic adapter that endpoint from a dev script or a browser test; no CLI flag or setting reaches it.'

const unreachable = (message: string, hint: string) => new PageUnavailable({ message, hint })

/** `9222` → `http://127.0.0.1:9222`; a scheme-less host → http; anything else is kept as given. */
const base = (raw: string): string => {
  const value = raw.trim().replace(/\/+$/u, '')
  if (/^\d+$/u.test(value)) return `http://127.0.0.1:${value}`
  if (value.includes('://')) return value
  return `http://${value}`
}

const isWebSocket = (endpoint: string) => endpoint.startsWith('ws://') || endpoint.startsWith('wss://')

const Target = Schema.Struct({
  id: Schema.String,
  title: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.String),
  webSocketDebuggerUrl: Schema.optionalKey(Schema.String),
})
const Targets = Schema.Array(Target)
type ListedTarget = typeof Target.Type

/** The page to drive: the one `match` names (URL, title or id substring), else the first http(s) page. */
const chooseTarget = (targets: ReadonlyArray<ListedTarget>, match: string | undefined): ListedTarget | undefined => {
  const pages = targets.filter(target => target.type === 'page' && target.webSocketDebuggerUrl !== undefined)
  if (match !== undefined && match !== '') {
    const needle = match.toLowerCase()
    return pages.find(page => [page.url ?? '', page.title ?? '', page.id].some(field => field.toLowerCase().includes(needle)))
  }
  return pages.find(page => (page.url ?? '').startsWith('http')) ?? pages[0]
}

const listTargets = (endpoint: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client
      .execute(HttpClientRequest.get(`${base(endpoint)}/json/list`))
      .pipe(
        Effect.mapError(error => unreachable(`no Chrome DevTools endpoint at ${base(endpoint)}: ${error.message}`, `Nothing answered there. ${timeoutHint}`)),
      )
    if (response.status !== 200)
      return yield* unreachable(
        `${base(endpoint)} answered HTTP ${response.status} for /json/list`,
        `${timeoutHint} A browser started with --remote-debugging-port answers /json/list.`,
      )
    return yield* HttpClientResponse.schemaBodyJson(Targets)(response).pipe(
      Effect.mapError(() => unreachable(`${base(endpoint)} did not answer a DevTools target list`, timeoutHint)),
    )
  }).pipe(Effect.withSpan('webmcp devtools targets list', { attributes: { endpoint: base(endpoint) } }))

/** The JSON frame Chrome sends back; `id` matches the request, `error` is a protocol refusal, events carry neither result nor id. */
const Frame = Schema.Struct({
  id: Schema.optionalKey(Schema.Number),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.optionalKey(Schema.Number), message: Schema.optionalKey(Schema.String) })),
})
const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(Frame))

const EvaluateAnswer = Schema.Struct({
  result: Schema.Struct({ value: Schema.optionalKey(Schema.Json), description: Schema.optionalKey(Schema.String) }),
  exceptionDetails: Schema.optionalKey(
    Schema.Struct({
      text: Schema.optionalKey(Schema.String),
      exception: Schema.optionalKey(Schema.Struct({ description: Schema.optionalKey(Schema.String), value: Schema.optionalKey(Schema.Json) })),
    }),
  ),
})

/** The text of an evaluation that threw: the page's own message, so a missing API or a refused tool reads as it does in a test. */
const exceptionText = (details: typeof EvaluateAnswer.Type.exceptionDetails): string => {
  const exception = details?.exception
  if (exception === undefined) return details?.text ?? 'the page threw'
  const described = exception.description ?? (typeof exception.value === 'string' ? exception.value : undefined)
  return described ?? 'the page threw'
}

/** One DevTools connection: requests are serialized, their answers matched by id, and events skipped. */
const makeSession = (webSocketDebuggerUrl: string) =>
  Effect.gen(function* () {
    const socket = yield* Socket.makeWebSocket(webSocketDebuggerUrl).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal))
    const writer = yield* socket.writer
    const { pull } = yield* socket.reader.pipe(
      Effect.mapError(error => unreachable(`could not connect to the page's DevTools WebSocket: ${error.message}`, timeoutHint)),
    )
    const decoder = new TextDecoder()
    const semaphore = yield* Semaphore.make(1)

    let nextId = 0
    const request = (method: string, params: Schema.Json): Effect.Effect<Schema.Json, PageUnavailable> =>
      semaphore
        .withPermits(1)(
          Effect.gen(function* () {
            const id = ++nextId
            yield* writer
              .write(JSON.stringify({ id, method, params }))
              .pipe(Effect.mapError(error => unreachable(`could not send ${method} to the page: ${error.message}`, timeoutHint)))
            for (;;) {
              const frames = yield* pull.pipe(
                Effect.mapError(error => unreachable(`the page's DevTools connection broke during ${method}: ${error.message}`, timeoutHint)),
              )
              for (const frame of frames) {
                const text = typeof frame === 'string' ? frame : decoder.decode(frame)
                const sender = Option.getOrUndefined(decodeFrame(text))
                if (sender === undefined || sender.id !== id) continue
                if (sender.error !== undefined)
                  return yield* unreachable(
                    `the page's browser refused ${method}: ${sender.error.message ?? `code ${sender.error.code ?? 0}`}`,
                    'The target may have closed, or not be the app: read /json/list and pass the intended target id.',
                  )
                return sender.result ?? null
              }
            }
          }),
        )
        .pipe(
          Effect.timeout('20 seconds'),
          Effect.catchTag('TimeoutError', () => unreachable(`the page did not answer ${method} in 20 s`, timeoutHint)),
        )
    return { request }
  })

/**
 * Runs `use` with a page reachable at `endpoint`: attaches to one open page (or to the `ws://` page URL given) and closes
 * the DevTools connection afterwards. `use` gets the driver's `Evaluates` shape, the page it talks to, and `send` for any
 * other DevTools command (a trusted `Input` click, `Accessibility.getFullAXTree`), answered as JSON.
 */
const withPage = <A>(
  options: {
    readonly endpoint: string
    readonly page?: string | undefined
    /** Named in a failure, so the message says which call could not reach the page. */
    readonly action?: string | undefined
  },
  use: (
    page: Evaluates & { readonly target: PageTarget; readonly send: (method: string, params: Schema.Json) => Effect.Effect<Schema.Json, PageUnavailable> },
  ) => Effect.Effect<A, PageUnavailable>,
): Effect.Effect<A, PageUnavailable, HttpClient.HttpClient> =>
  Effect.scoped(
    Effect.gen(function* () {
      const action = options.action ?? 'the page'
      const endpoint = base(options.endpoint)
      const targets = isWebSocket(endpoint) ? [] : yield* listTargets(endpoint)
      const listed = Option.map(Option.fromUndefinedOr(chooseTarget(targets, options.page)), toDevtoolsTarget)
      if (Option.isNone(listed) && !isWebSocket(endpoint))
        return yield* unreachable(
          `no open page at ${endpoint}${options.page === undefined ? '' : ` matching "${options.page}"`}`,
          `Open the NOTREcode web UI in the Chrome you started with --remote-debugging-port (${endpoint}), or pass --page <url substring>.`,
        )
      const session = yield* makeSession(Option.match(listed, { onNone: () => endpoint, onSome: target => target.webSocketDebuggerUrl }))
      // `evaluate` mirrors Playwright's `page.evaluate`, the shape the driver takes from either a real browser or this
      // DevTools session, so it answers a Promise.
      const evaluate = <R, Input>(pageFunction: (argument: Input) => R | Promise<R>, argument: Input): Promise<R> =>
        // oxlint-disable-next-line effect-antislop/no-domain-effect-run -- the Promise-shaped adapter above: the session's request is run once here, at the Playwright boundary, and the driver takes the same shape from a real browser
        Effect.runPromise(
          session.request('Runtime.evaluate', {
            expression: `(${pageFunction.toString()})(${JSON.stringify(argument)})`,
            awaitPromise: true,
            returnByValue: true,
          }),
        ).then(raw => {
          // The page is an untrusted boundary reached through a JSON frame: decode once, then mirror `page.evaluate`'s
          // generic (Playwright types it the same way; the caller names what the page's own function returns).
          const answer = Schema.decodeUnknownSync(EvaluateAnswer)(raw)
          if (answer.exceptionDetails !== undefined)
            throw unreachable(`${action}: ${exceptionText(answer.exceptionDetails)}`, 'Fix the page function and run the tool again.')
          // SAFETY: the page function whose source was just evaluated declared this return type, and `Runtime.evaluate`
          // with `returnByValue` hands back that same value as JSON; the decoded `Schema.Json` is that value.
          return answer.result.value as R
        })
      const location = yield* Effect.tryPromise({
        try: () => evaluate(() => ({ url: globalThis.location.href, title: globalThis.document.title }), {}),
        catch: cause =>
          unreachable(
            `${action}: could not read the page's address: ${cause instanceof PageUnavailable ? cause.message : cause instanceof Error ? cause.message : String(cause)}`,
            timeoutHint,
          ),
      })
      const known = Option.getOrUndefined(listed)
      return yield* use({
        evaluate,
        send: session.request,
        target: { id: known?.id ?? '', title: location.title || known?.title || '', url: location.url || known?.url || '' },
      })
    }),
  ).pipe(Effect.withSpan('webmcp page attach', { attributes: { page: options.action ?? 'page tools' } }))

const toDevtoolsTarget = (target: ListedTarget): DevtoolsTarget => ({
  id: target.id,
  title: target.title ?? '',
  url: target.url ?? '',
  webSocketDebuggerUrl: target.webSocketDebuggerUrl ?? '',
})

/**
 * The page channel's exports, as one namespace: the endpoint parser, the target picker and the attach. `layer` provides
 * what `withPage` needs (a real fetch-backed `HttpClient`), built once per plugin generation.
 */
export const Devtools = { layer: FetchHttpClient.layer, base, chooseTarget, withPage }
