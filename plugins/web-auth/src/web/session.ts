import * as BrowserSocket from '@effect/platform-browser/BrowserSocket'
import { uiContributions } from '@notrecode/runtime-contracts/ui-contribution'
import { connect, type ClientError, type TransportClient } from '@notrecode/transport/client'
import { LoginStore, type StoredSession } from '../login-store.ts'
import { Effect, Option, Schema } from 'effect'
import { passkeysOffered, recoverWithPasskey as recoverPasskey, savePasskey } from './passkey-ceremony.ts'
import { disabledPluginServing, ServingPlugin } from './plugin-off.ts'
import type { SessionProblem } from './session-watch.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * The served page's credential: `POST /web/login` trades the one-time code a `notre web login` link carries for a browser
 * session token, and the token is kept per origin in `localStorage` so a reload stays signed in. It is a credential, not
 * page state: nothing else writes it, and the service worker never caches it.
 *
 * The session's own id and expiry ride along (`{ token, sessionId, participant, expiresAt }`, the `web.redeem`
 * contract), kept by web-app's `LoginStore`, so Settings › Sign-out timer can say when this browser signs out and let the
 * person extend it.
 *
 * The route's answer is the boundary: its JSON is decoded once here, so a page from an older build never trusts a shape
 * it cannot read.
 */
const LoginParticipant = Schema.Struct({ id: Schema.String, kind: Schema.String })

const Redeemed = Schema.Struct({
  token: Schema.String,
  sessionId: Schema.optionalKey(Schema.String),
  participant: LoginParticipant,
  expiresAt: Schema.Int,
})

/** Why a sign-in failed. The server's own words and recovery path, or the one an unreachable server earns. */
class LoginFailed extends Schema.TaggedError<LoginFailed>()('LoginFailed', { message: Schema.String, hint: Schema.String }) {}

const save = LoginStore.save

const keptOf = (redeemed: typeof Redeemed.Type): StoredSession =>
  redeemed.sessionId === undefined
    ? { token: redeemed.token, participant: redeemed.participant, expiresAt: redeemed.expiresAt }
    : { token: redeemed.token, sessionId: redeemed.sessionId, participant: redeemed.participant, expiresAt: redeemed.expiresAt }

const Refusal = Schema.Struct({ error: Schema.String, hint: Schema.optionalKey(Schema.String) })

/**
 * The owner-approved way in: the browser asks for access and keeps the request id this origin's own tab holds, then
 * polls until the owner approves. Neither the request id nor the session token is ever printed; both stay in this tab.
 */
const requestStorageKey = 'notrecode.accessRequest'

const AccessCreated = Schema.Struct({
  requestId: Schema.String,
  matchCode: Schema.String,
  host: Schema.String,
  expiresAt: Schema.Int,
  /** `notre approve <match code>`; never a path or a secret. */
  approveCommand: Schema.String,
  /** The server runs on a non-default home, so the owner runs it as that server's user and home. */
  otherHome: Schema.Boolean,
})

/** Optional command: a tab that asked before this field existed still reads its request, and the next poll fills it in. */
const KeptRequest = Schema.Struct({
  requestId: Schema.String,
  matchCode: Schema.String,
  host: Schema.String,
  expiresAt: Schema.Int,
  approveCommand: Schema.optionalKey(Schema.String),
  otherHome: Schema.optionalKey(Schema.Boolean),
})
type KeptRequest = typeof KeptRequest.Type

export const AccessStatus = Schema.Union([
  Schema.TaggedStruct('Pending', {
    matchCode: Schema.String,
    host: Schema.String,
    expiresAt: Schema.Int,
    approveCommand: Schema.String,
    otherHome: Schema.Boolean,
  }),
  Schema.TaggedStruct('Approved', { token: Schema.String, sessionId: Schema.optionalKey(Schema.String), participant: LoginParticipant, expiresAt: Schema.Int }),
  Schema.TaggedStruct('Denied', {}),
  Schema.TaggedStruct('Expired', {}),
  Schema.TaggedStruct('Used', {}),
])
export type AccessStatus = typeof AccessStatus.Type

const decodeCreated = Schema.decodeUnknownOption(Schema.fromJsonString(AccessCreated))
const decodeStatus = Schema.decodeUnknownOption(Schema.fromJsonString(AccessStatus))
const decodeKept = Schema.decodeUnknownOption(Schema.fromJsonString(KeptRequest))

const failureOf = (options: { readonly response: Response; readonly body: string; readonly hint: string }): LoginFailed => {
  const server = Schema.decodeUnknownOption(Schema.fromJsonString(Refusal))(options.body)
  return Option.match(server, {
    onNone: () => new LoginFailed({ message: `the server refused the request (HTTP ${String(options.response.status)})`, hint: options.hint }),
    onSome: value => new LoginFailed({ message: value.error, hint: value.hint ?? options.hint }),
  })
}

/** `POST /web/request`: one pending request; the id it returns is the only way to poll it, and it stays in this tab. */
const requestAccess = Effect.fn('access request')(function* (name: string): Effect.fn.Return<typeof AccessCreated.Type, LoginFailed> {
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch('/web/request', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(name.trim() === '' ? {} : { name: name.trim().slice(0, 40) }),
      }),
    catch: error =>
      new LoginFailed({
        message: `could not reach this server: ${reasonOf(error)}`,
        hint: 'Check that the `notre serve` process is still running, then reload the page.',
      }),
  })
  const body = yield* Effect.tryPromise({
    try: () => response.text(),
    catch: error =>
      new LoginFailed({ message: `the request answer could not be read (HTTP ${String(response.status)}): ${reasonOf(error)}`, hint: freshLinkHint }),
  })
  if (!response.ok)
    return yield* Effect.fail(
      failureOf({
        response,
        body,
        hint: 'Run `notre web login` for a link instead, or wait for the owner to clear a pending request and ask again.',
      }),
    )
  const decoded = decodeCreated(body)
  if (Option.isNone(decoded))
    return yield* Effect.fail(new LoginFailed({ message: 'the server answered a request this page cannot read', hint: freshLinkHint }))

  return decoded.value
})

/** `POST /web/request/status`: the owner's answer, and the one session token when approved. */
const pollAccess = Effect.fn('access poll')(function* (requestId: string): Effect.fn.Return<AccessStatus, LoginFailed> {
  const response = yield* Effect.tryPromise({
    try: () => fetch('/web/request/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId }) }),
    catch: error =>
      new LoginFailed({
        message: `could not reach this server: ${reasonOf(error)}`,
        hint: 'Check that the `notre serve` process is still running, then reload the page.',
      }),
  })
  const body = yield* Effect.tryPromise({
    try: () => response.text(),
    catch: error =>
      new LoginFailed({ message: `the status answer could not be read (HTTP ${String(response.status)}): ${reasonOf(error)}`, hint: freshLinkHint }),
  })
  if (!response.ok) return yield* Effect.fail(failureOf({ response, body, hint: freshLinkHint }))
  const decoded = decodeStatus(body)
  if (Option.isNone(decoded)) return yield* Effect.fail(new LoginFailed({ message: 'the server answered a status this page cannot read', hint: freshLinkHint }))

  return decoded.value
})

/** The request this tab keeps, if it is still inside its five minutes; an expired one is forgotten. */
const keptRequest = (): Option.Option<KeptRequest> => {
  const raw = globalThis.sessionStorage?.getItem(requestStorageKey) ?? ''
  const decoded = decodeKept(raw)
  if (Option.isNone(decoded)) return Option.none()
  if (decoded.value.expiresAt <= WallClock.currentTimeMillis()) {
    globalThis.sessionStorage?.removeItem(requestStorageKey)
    return Option.none()
  }
  return decoded
}

const rememberRequest = (request: KeptRequest): void =>
  globalThis.sessionStorage?.setItem(requestStorageKey, Schema.encodeSync(Schema.fromJsonString(KeptRequest))(request))
const forgetRequest = (): void => globalThis.sessionStorage?.removeItem(requestStorageKey)

/** Saves a session the owner approved, then the page reloads and probes it exactly like a redeemed link. */
const adopt = (session: {
  readonly token: string
  readonly sessionId?: string | undefined
  readonly participant: { readonly id: string; readonly kind: string }
  readonly expiresAt: number
}): void =>
  save(
    session.sessionId === undefined
      ? { token: session.token, participant: session.participant, expiresAt: session.expiresAt }
      : { token: session.token, sessionId: session.sessionId, participant: session.participant, expiresAt: session.expiresAt },
  )

const freshLinkHint = 'Run `notre web login` for a fresh link: a link works once, for ten minutes.'

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : 'the server did not answer')

/** The server's answer: the session token and who it acts as. */
const signIn = Effect.fn('sign in')(function* (code: string): Effect.fn.Return<StoredSession, LoginFailed> {
  const response = yield* Effect.tryPromise({
    try: () => fetch('/web/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.trim() }) }),
    catch: error =>
      new LoginFailed({
        message: `could not reach this server: ${reasonOf(error)}`,
        hint: 'Check that the `notre serve` process is still running, then reload the page.',
      }),
  })
  const body = yield* Effect.tryPromise({
    try: () => response.text(),
    catch: error => new LoginFailed({ message: `the sign-in answer could not be read (HTTP ${response.status}): ${reasonOf(error)}`, hint: freshLinkHint }),
  })
  if (!response.ok) {
    const server = Schema.decodeUnknownOption(Schema.fromJsonString(Refusal))(body)
    return yield* Option.match(server, {
      onNone: () => Effect.fail(new LoginFailed({ message: `sign-in failed (HTTP ${response.status})`, hint: freshLinkHint })),
      onSome: value => Effect.fail(new LoginFailed({ message: value.error, hint: value.hint ?? freshLinkHint })),
    })
  }
  const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(Redeemed))(body)
  if (Option.isNone(decoded))
    return yield* Effect.fail(new LoginFailed({ message: 'the server answered a session this page cannot read', hint: freshLinkHint }))
  const session = keptOf(decoded.value)
  yield* Effect.sync(() => save(session))

  return session
})

/** A same-origin `POST` that answers a session with no code: kept like a redeemed link; any other answer is `None`. */
const keptFrom = (path: '/web/resume' | '/web/tailnet'): Effect.Effect<Option.Option<StoredSession>> =>
  Effect.tryPromise(async () => {
    const response = await fetch(path, { method: 'POST' })
    return response.ok ? Schema.decodeUnknownOption(Schema.fromJsonString(Redeemed))(await response.text()) : Option.none()
  }).pipe(
    Effect.orElseSucceed(() => Option.none()),
    Effect.map(Option.map(keptOf)),
    Effect.tap(Option.match({ onNone: () => Effect.void, onSome: session => Effect.sync(() => save(session)) })),
  )

/**
 * The session this origin's HttpOnly cookie still names, when the page's own storage lost it (Safari clears
 * script-writable storage after seven days without a visit).
 */
const resume = () => keptFrom('/web/resume')

/** A sign-in with no link for a tailnet login the owner listed: the server checks that tailscaled carried the request. */
const tailnet = () => keptFrom('/web/tailnet')

/** Signs this phone back in with the passkey it saved: the session is kept like a redeemed link. */
const recoverWithPasskey = () =>
  recoverPasskey().pipe(
    Effect.map(keptOf),
    Effect.tap(session => Effect.sync(() => save(session))),
  )

/**
 * The page's credential when this server signs nobody in (`web-auth` off on loopback): `GET /web/local` answers it to the
 * page's own origin only. Any other answer (a server that signs people in, an older one) is `None`, and the page signs in
 * as before. Never stored: a reload asks again, so a restarted server's new credential is picked up.
 */
const LocalCredential = Schema.Struct({ token: Schema.String, participant: LoginParticipant })

const local = (): Effect.Effect<Option.Option<typeof LocalCredential.Type>> =>
  Effect.tryPromise(async () => {
    const response = await fetch('/web/local', { headers: { accept: 'application/json' } })
    return response.ok ? Schema.decodeUnknownOption(Schema.fromJsonString(LocalCredential))(await response.text()) : Option.none()
  }).pipe(Effect.orElseSucceed(() => Option.none()))

const wsOrigin = globalThis.location.origin.replace(/^http/, 'ws')

/**
 * What one `ui.contributions` call on the kept session says about it: accepted, and the server's `server.expose` names
 * `@ui` (every UI operation is refused otherwise, with the command the sign-in screen shows), or why not.
 */
const verdictOf = (call: Effect.Effect<unknown, ClientError>): Effect.Effect<SessionProblem> =>
  call.pipe(
    Effect.as<SessionProblem>('served'),
    Effect.catchTag('Unauthenticated', () => Effect.succeed<SessionProblem>('expired')),
    // `by: 'credential'` is the resolver's answer that this session was revoked or expired (the transport keeps the
    // same words as an unexposed operation, so the tag alone cannot say which): the page asks for a new link.
    Effect.catchTag('OperationDenied', error =>
      Effect.succeed<SessionProblem>(error.by === 'credential' ? 'expired' : error.operationId === uiContributions.id ? 'exposure' : 'unreachable'),
    ),
    Effect.catchTag('Disconnected', () => Effect.succeed<SessionProblem>('unreachable')),
    // A version skew or a missing operation: the page cannot enter, and says so rather than reload-looping.
    Effect.catchTags({
      ProtocolError: () => Effect.succeed<SessionProblem>('broken'),
      ResolutionError: () => Effect.succeed<SessionProblem>('broken'),
      ApprovalRequired: () => Effect.succeed<SessionProblem>('broken'),
      InvalidInput: () => Effect.succeed<SessionProblem>('broken'),
      PlanDrift: () => Effect.succeed<SessionProblem>('broken'),
    }),
  )

/**
 * One throwaway connection before the app mounts, on the kept session. Only the strict path pays for it (`strictNext`):
 * a normal load checks on the shell's own connection instead (`check`), so the composer never waits for a second socket.
 */
const probe = (token: string): Effect.Effect<SessionProblem> =>
  verdictOf(
    Effect.scoped(
      connect(wsOrigin, { token, client: { kind: 'web', name: 'NOTREcode web', platform: navigator.platform.slice(0, 40) } }).pipe(
        Effect.flatMap(client => client.invoke(uiContributions, {})),
      ),
    ).pipe(Effect.provide(BrowserSocket.layerWebSocketConstructor)),
  )

/** The same verdict on a connection the page already holds: the shell's, once it is welcomed. */
const check = (client: TransportClient): Effect.Effect<SessionProblem> => verdictOf(client.invoke(uiContributions, {}))

/**
 * The periodic watch's verdict on the connection the page already holds: one thread row proves the credential still
 * holds without the 74 kB UI catalogue the boot check reads. The list is served to every credential that reaches the
 * app, a guest's included, and a revoked session is refused by the resolver before the operation runs. Any other failure
 * (the list's own storage or cursor refusal, a defect) is a check to retry with backoff, never a session that ended.
 */
const stillServed = (client: TransportClient): Effect.Effect<SessionProblem> =>
  client.invokeById('threads.list', { limit: 1 }).pipe(
    Effect.as<SessionProblem>('served'),
    Effect.catchTag('Unauthenticated', () => Effect.succeed<SessionProblem>('expired')),
    Effect.catchTag('OperationDenied', error => Effect.succeed<SessionProblem>(error.by === 'credential' ? 'expired' : 'unreachable')),
    Effect.catchCause(() => Effect.succeed<SessionProblem>('unreachable')),
  )

/**
 * The next load of this tab takes the strict path: the throwaway probe before anything mounts, so a session the shell's
 * own check refused gets the sign-in screen that names why. Per tab, and spent by the load that reads it, so it can
 * never loop.
 */
const strictKey = 'notrecode.strictBoot'

const strictNext = (): void => globalThis.sessionStorage.setItem(strictKey, '1')

const takeStrict = (): boolean => {
  const strict = globalThis.sessionStorage.getItem(strictKey) !== null
  globalThis.sessionStorage.removeItem(strictKey)
  return strict
}

const decodeServingPlugins = Schema.decodeUnknownEffect(Schema.Array(ServingPlugin))

/**
 * The sign-in screen for a kept session the probe answered `exposure`: the turned-off plugin that would serve the UI
 * operations it was refused, when one is off, else the `server.expose` hint. Asked when the probe answered
 * `exposure`: an unregistered operation is refused like an unexposed one, so `plugins.list` (served by the core runtime
 * even with the plugin manager off) tells "ui-host is off" from "server.expose lacks @ui".
 */
const unservedUi = (token: string): Effect.Effect<{ readonly mode: 'exposure' } | { readonly mode: 'plugin-off'; readonly plugin: string }> =>
  Effect.scoped(
    connect(wsOrigin, { token, client: { kind: 'web', name: 'NOTREcode web', platform: navigator.platform.slice(0, 40) } }).pipe(
      Effect.flatMap(client => client.invokeById('plugins.list', {})),
      Effect.flatMap(decodeServingPlugins),
    ),
  ).pipe(
    Effect.provide(BrowserSocket.layerWebSocketConstructor),
    Effect.map(plugins => disabledPluginServing({ plugins, operationId: uiContributions.id })),
    Effect.orElseSucceed(() => Option.none<string>()),
    Effect.map(Option.match({ onNone: () => ({ mode: 'exposure' as const }), onSome: plugin => ({ mode: 'plugin-off' as const, plugin }) })),
  )

/** The login session this origin keeps, as one boundary: read, write, forget, trade a code for one, prove a kept one. */
/** The credential a running page holds: the current token, and, for the local one, the way to renew it. */
export interface HeldCredential {
  readonly current: () => string
  readonly renew?: Effect.Effect<Option.Option<string>>
}

/**
 * The local credential lives as long as the server process: one that took this server's place (`notre serve --restart`)
 * refuses it, and the page asks this machine's server for its own instead of reloading.
 */
const localCredential = (initial: string): HeldCredential & { readonly renew: Effect.Effect<Option.Option<string>> } => {
  let token = initial
  return {
    current: () => token,
    renew: local().pipe(
      Effect.map(Option.map(renewed => renewed.token)),
      Effect.tap(renewed =>
        Effect.sync(() => {
          if (Option.isSome(renewed)) token = renewed.value
        }),
      ),
    ),
  }
}

/** A refused credential that renews is still served: the transport reconnects with the renewed token. */
const afterExpiry = (credential: HeldCredential, problem: SessionProblem): Effect.Effect<SessionProblem> =>
  problem === 'expired' && credential.renew !== undefined
    ? Effect.map(credential.renew, renewed => (Option.isSome(renewed) ? ('served' as const) : problem))
    : Effect.succeed(problem)

/** The watch's own check, on the connection the page already holds: it opens no socket of its own. */
const watchedOn = (client: TransportClient, credential: HeldCredential): Effect.Effect<SessionProblem> =>
  stillServed(client).pipe(Effect.flatMap(problem => afterExpiry(credential, problem)))

export class LoginSession {
  static readonly stored = LoginStore.stored
  static readonly clear = LoginStore.clear
  static readonly signIn = signIn
  static readonly resume = resume
  static readonly tailnet = tailnet
  static readonly savePasskey = savePasskey
  static readonly recoverWithPasskey = recoverWithPasskey
  static readonly passkeysOffered = passkeysOffered
  static readonly probe = probe
  static readonly check = check
  static readonly strictNext = strictNext
  static readonly takeStrict = takeStrict
  static readonly unservedUi = unservedUi
  static readonly request = requestAccess
  static readonly poll = pollAccess
  static readonly keptRequest = keptRequest
  static readonly rememberRequest = rememberRequest
  static readonly forgetRequest = forgetRequest
  static readonly adopt = adopt
  static readonly local = local
  static readonly localCredential = localCredential
  static readonly watchedOn = watchedOn
}
