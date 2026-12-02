import { BrowserSocket } from '@effect/platform-browser'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { connect } from '@maocode/transport/client'
import { Effect, Option, Schema } from 'effect'

/**
 * The served page's credential: `POST /web/login` trades the one-time code a `mao web login` link carries for a browser
 * session token, and the token is kept per origin in `localStorage` so a reload stays signed in. It is a credential, not
 * page state: nothing else writes it, and the service worker never caches it.
 *
 * The session's own id and expiry ride along (`{ token, sessionId, participant, expiresAt }`, the `web.redeem`
 * contract), so Settings › Sign-out timer can say when this browser signs out and let the person extend it: past the server's
 * ceiling that extension asks a person first. Both are optional, because a session stored by an older build has them
 * neither, and the page then names the sign-in it needs instead of guessing.
 *
 * The route's answer is the boundary: its JSON is decoded once here, so a page from an older build never trusts a shape
 * it cannot read.
 */
const storageKey = 'maocode.session'

const LoginParticipant = Schema.Struct({ id: Schema.String, kind: Schema.String })

const Redeemed = Schema.Struct({
  token: Schema.String,
  sessionId: Schema.optionalKey(Schema.String),
  participant: LoginParticipant,
  expiresAt: Schema.Int,
})

/**
 * What this origin keeps: the token, who it acts as, the id of the session row it minted (which Settings › Signed-in browsers hands
 * to `web.revoke` so a device ends itself and nothing else) and when that session ends, which Settings › Sign-out timer extends
 * through `web.extend`. Both are optional because a page signed in by an older server, or by a build before these fields,
 * still holds a working token, and the sections say what they do not know instead of guessing.
 */
const StoredSession = Schema.Struct({
  token: Schema.String,
  sessionId: Schema.optionalKey(Schema.String),
  participant: LoginParticipant,
  /** When this session ends, in milliseconds. Absent on a session an older build stored. */
  expiresAt: Schema.optionalKey(Schema.Int),
})
type StoredSession = typeof StoredSession.Type

/** Why a sign-in failed. The server's own words and recovery path, or the one an unreachable server earns. */
class LoginFailed extends Schema.TaggedError<LoginFailed>()('LoginFailed', { message: Schema.String, hint: Schema.String }) {}

const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(StoredSession))
const encodeStored = Schema.encodeSync(Schema.fromJsonString(StoredSession))

/** What this origin keeps, when it holds a session the schema still reads. */
const stored = (): Option.Option<StoredSession> => decodeStored(globalThis.localStorage?.getItem(storageKey) ?? '')

const save = (session: StoredSession): void => globalThis.localStorage?.setItem(storageKey, encodeStored(session))

const clear = (): void => globalThis.localStorage?.removeItem(storageKey)

const Refusal = Schema.Struct({ error: Schema.String, hint: Schema.optionalKey(Schema.String) })

/**
 * The owner-approved way in: the browser asks for access and keeps the request id this origin's own tab holds, then
 * polls until the owner approves. Neither the request id nor the session token is ever printed; both stay in this tab.
 */
const requestStorageKey = 'maocode.accessRequest'

const AccessCreated = Schema.Struct({
  requestId: Schema.String,
  matchCode: Schema.String,
  host: Schema.String,
  expiresAt: Schema.Int,
  /** `mao approve <match code>`; never a path or a secret. */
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
const requestAccess = (name: string): Effect.Effect<typeof AccessCreated.Type, LoginFailed> =>
  Effect.gen(function* () {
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
          hint: 'Check that the `mao serve` process is still running, then reload the page.',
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
          hint: 'Run `mao web login` for a link instead, or wait for the owner to clear a pending request and ask again.',
        }),
      )
    const decoded = decodeCreated(body)
    if (Option.isNone(decoded))
      return yield* Effect.fail(new LoginFailed({ message: 'the server answered a request this page cannot read', hint: freshLinkHint }))
    return decoded.value
  })

/** `POST /web/request/status`: the owner's answer, and the one session token when approved. */
const pollAccess = (requestId: string): Effect.Effect<AccessStatus, LoginFailed> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => fetch('/web/request/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId }) }),
      catch: error =>
        new LoginFailed({
          message: `could not reach this server: ${reasonOf(error)}`,
          hint: 'Check that the `mao serve` process is still running, then reload the page.',
        }),
    })
    const body = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: error =>
        new LoginFailed({ message: `the status answer could not be read (HTTP ${String(response.status)}): ${reasonOf(error)}`, hint: freshLinkHint }),
    })
    if (!response.ok) return yield* Effect.fail(failureOf({ response, body, hint: freshLinkHint }))
    const decoded = decodeStatus(body)
    if (Option.isNone(decoded))
      return yield* Effect.fail(new LoginFailed({ message: 'the server answered a status this page cannot read', hint: freshLinkHint }))
    return decoded.value
  })

/** The request this tab keeps, if it is still inside its five minutes; an expired one is forgotten. */
const keptRequest = (): Option.Option<KeptRequest> => {
  const raw = globalThis.sessionStorage?.getItem(requestStorageKey) ?? ''
  const decoded = decodeKept(raw)
  if (Option.isNone(decoded)) return Option.none()
  if (decoded.value.expiresAt <= Date.now()) {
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

/**
 * Records the expiry an extension answered with, so Settings › Sign-out timer draws the new date at once. A stored session that
 * is gone (another tab signed out meanwhile) changes nothing.
 */
const touch = (expiresAt: number): void => {
  const kept = stored()
  if (Option.isNone(kept)) return
  save({ ...kept.value, expiresAt })
}

const freshLinkHint = 'Run `mao web login` for a fresh link: a link works once, for ten minutes.'

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : 'the server did not answer')

/** The server's answer: the session token and who it acts as. */
const signIn = (code: string): Effect.Effect<StoredSession, LoginFailed> =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => fetch('/web/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.trim() }) }),
      catch: error =>
        new LoginFailed({
          message: `could not reach this server: ${reasonOf(error)}`,
          hint: 'Check that the `mao serve` process is still running, then reload the page.',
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
    const session: StoredSession =
      decoded.value.sessionId === undefined
        ? { token: decoded.value.token, participant: decoded.value.participant, expiresAt: decoded.value.expiresAt }
        : { token: decoded.value.token, sessionId: decoded.value.sessionId, participant: decoded.value.participant, expiresAt: decoded.value.expiresAt }
    yield* Effect.sync(() => save(session))
    return session
  })

/** Why a kept session cannot enter the app: the server refused it, or it serves no UI operations under its `@ui`. */
type SessionProblem = 'served' | 'expired' | 'exposure' | 'unreachable' | 'broken'

const wsOrigin = globalThis.location.origin.replace(/^http/, 'ws')

/**
 * One throwaway connection before the app mounts, on the kept session: it proves the token is still accepted and that
 * the server's `server.expose` names `@ui` (every UI operation is refused otherwise, with the command the sign-in screen
 * shows). It loads with this module, on the sign-in path, so the page's first load pays nothing for it.
 */
const probe = (token: string): Effect.Effect<SessionProblem> =>
  Effect.scoped(
    connect(wsOrigin, { token, client: { kind: 'web', name: 'maocode web', platform: navigator.platform.slice(0, 40) } }).pipe(
      Effect.flatMap(client => client.invoke(uiContributions, {})),
    ),
  ).pipe(
    Effect.provide(BrowserSocket.layerWebSocketConstructor),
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
 * The id of the session this page signed in with, when the server answered one: Settings › Signed-in browsers passes it to
 * `web.revoke`, so a sign-out ends this browser only.
 */
const ownSessionId = (): Option.Option<string> => Option.flatMap(stored(), session => Option.fromUndefinedOr(session.sessionId))

/** The login session this origin keeps, as one boundary: read, write, forget, trade a code for one, prove a kept one. */
export class LoginSession {
  static readonly stored = stored
  static readonly ownSessionId = ownSessionId
  static readonly clear = clear
  static readonly signIn = signIn
  static readonly probe = probe
  static readonly request = requestAccess
  static readonly poll = pollAccess
  static readonly keptRequest = keptRequest
  static readonly rememberRequest = rememberRequest
  static readonly forgetRequest = forgetRequest
  static readonly adopt = adopt
  static readonly touch = touch
}
