import { type ElsewhereProbe } from '@maocode/runs/contracts'
import { PairedServers, type WebServer } from '@maocode/runtime-contracts/servers'
import { Duration, Effect, Layer, Option, Redacted, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import type { ConfigStoreShape, JsonObject } from './config-store.ts'
import type { SecretsShape } from './secrets.ts'

/**
 * The status probe `runs.elsewhere` asks a paired server for: one `runs.list` bounded to a single active run, sent with
 * the token this installation paired that server under, resolved here and never handed to a client. It carries no thread
 * id and reads no title, so an installation-wide check learns whether anything runs there and nothing else.
 */
const statusInput = { states: ['queued', 'running', 'waitingApproval', 'waiting'], limit: 1 } as const

/** One `runs.list` answer, in the fields a status probe reads. */
const ListedRun = Schema.Struct({ state: Schema.String })

/** States a run is settled in: a listing with nothing else in it means that server is idle. */
const settled = new Set(['completed', 'failed', 'cancelled'])

/** The budgets one probe runs on, each overridable: a status screen must never wait on a server that stopped answering. */
export interface PairedServerProbeOptions {
  /** The installation's own config store: only its installation scope is read, so a project can never redirect a token. */
  readonly store: ConfigStoreShape
  /** The installation's secret store: a paired server's token is a `secret:ALIAS` resolved here, server-side. */
  readonly secrets: SecretsShape
  /** The client a probe dials with; a host without one gets Node's. */
  readonly client?: Layer.Layer<HttpClient.HttpClient> | undefined
  /** How long one server may take to answer. Default 2 seconds. */
  readonly timeout?: Duration.Input | undefined
  /** Servers asked at once. Default 4. */
  readonly concurrency?: number | undefined
}

const tokenHint = 'its stored token is not set on this machine: `mao secrets list` shows which, then `mao secrets set <ALIAS>`'
const unreachableHint = 'the server did not answer: check that `mao serve` is running there, then run Check now again'
const olderHint = 'that server does not serve `runs.list`: update it, then run Check now again'
const refusedHint = 'the server refused the token this installation keeps for it: pair it again with `mao servers add <name> <url> --code <code>`'

/** `POST <address>/invoke/<operation>`: the transport's own unary channel, at the address the pairing recorded. */
const endpointOf = (url: string, operation: string) => `${url.replace(/\/+$/u, '')}/invoke/${operation}`

/**
 * What one paired server answered. The token is the credential this installation stored for it, so a refusal is about
 * that token and never a signal to try another one; nothing here forwards a credential to a third host or follows a
 * redirect (`HttpClient` follows none by default).
 */
const probeServer = (options: PairedServerProbeOptions, server: WebServer): Effect.Effect<ElsewhereProbe, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const token = yield* options.secrets.resolve(server.token).pipe(
      Effect.mapError(() => null),
      Effect.orElseSucceed(() => null),
    )
    if (token === null) return { state: 'refused', hint: tokenHint }
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.post(endpointOf(server.url, 'runs.list')).pipe(
      HttpClientRequest.setHeader('authorization', `Bearer ${Redacted.value(token)}`),
      HttpClientRequest.setHeader('accept', 'application/json'),
      HttpClientRequest.bodyJsonUnsafe(statusInput),
    )
    const answer = yield* client.execute(request).pipe(
      Effect.flatMap(response => response.text.pipe(Effect.map(body => ({ status: response.status, body })))),
      Effect.result,
      Effect.timeoutOption(options.timeout ?? '2 seconds'),
    )
    if (answer._tag === 'None') return { state: 'unreachable', hint: unreachableHint }
    if (answer.value._tag === 'Failure') return { state: 'unreachable', hint: unreachableHint }
    const { status, body } = answer.value.success
    if (status === 401 || status === 403) return { state: 'refused', hint: refusedHint }
    if (status === 404) return { state: 'unknown', hint: olderHint }
    if (status !== 200) return { state: 'unknown', hint: unreachableHint }
    const listed = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(ListedRun)))(body)
    if (Option.isNone(listed)) return { state: 'unknown', hint: unreachableHint }
    const live = listed.value.some(run => !settled.has(run.state))
    return { state: live ? 'running' : 'idle' }
  })

/**
 * One configuration document, in the one path this probe reads: `plugins.builtin.web-app.config.servers`. Decoded with the
 * same contract `mao servers` writes, so a document that names anything else is no pairs at all.
 */
const SettingsDocument = Schema.Struct({
  plugins: Schema.optionalKey(
    Schema.Struct({
      builtin: Schema.optionalKey(Schema.Struct({ 'web-app': Schema.optionalKey(Schema.Struct({ config: Schema.optionalKey(PairedServers) })) })),
    }),
  ),
})

/**
 * The servers this installation paired, from its installation-scope document only. A project or a thread document can
 * name an address, a name or a token reference, and none of them reaches a probe: the pairs to spend a stored credential
 * on are the installation's own, written by `mao servers add`.
 */
const pairedServers = (options: PairedServerProbeOptions): Effect.Effect<ReadonlyArray<WebServer>> =>
  Effect.gen(function* () {
    const document = yield* options.store.read({ scope: 'installation' }).pipe(Effect.orElseSucceed(() => Option.none<JsonObject>()))
    if (Option.isNone(document)) return []
    const decoded = Schema.decodeUnknownOption(SettingsDocument)(document.value)
    if (Option.isNone(decoded)) return []
    return decoded.value.plugins?.builtin?.['web-app']?.config?.servers ?? []
  })

/**
 * The HTTP client one probe run dials with: the one a caller supplied, else the platform's own `fetch`. `fetch` aborts the
 * request when the probe's budget interrupts it, which is what keeps a status screen answering while a paired server
 * hangs; the Node agent's socket read does not.
 */
const clientLayer = (explicit: Layer.Layer<HttpClient.HttpClient> | undefined): Layer.Layer<HttpClient.HttpClient> => explicit ?? FetchHttpClient.layer

/** One shared index: the probe results a report reads, keyed by the `elsewherePlaces` row id each is about. */
const rowId = (server: WebServer) => `server:${server.name}`

/**
 * The status probe for the servers this installation paired, as `runs.elsewhere` with `probe` asks it: one bounded
 * `runs.list` per server through the transport's authenticated unary channel, with that server's own stored token.
 *
 * It reads the installation-scope `PairedServers` setting, never a project's and never a URL from the caller, so nothing
 * a project sets can redirect a credential. It answers a state per `server:<name>` row and nothing else: no address, no
 * token reference, no remote thread id and no title, and no raw failure. The budgets are 4 at a time and 2 s each, so a
 * status screen answers while a server hangs.
 */
export const pairedServerProbe = (options: PairedServerProbeOptions): Effect.Effect<Readonly<Record<string, ElsewhereProbe>>> =>
  Effect.gen(function* () {
    const servers = yield* pairedServers(options)
    if (servers.length === 0) return {}
    const client = clientLayer(options.client)
    const answers = yield* Effect.forEach(servers, server => probeServer(options, server).pipe(Effect.map(probe => [rowId(server), probe] as const)), {
      concurrency: options.concurrency ?? 4,
    }).pipe(Effect.provide(client))
    return Object.fromEntries(answers)
  })
