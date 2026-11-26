import { BrowserSocket } from '@effect/platform-browser'
import { uiContributions } from '@maocode/docklayout/contracts'
import { connect } from '@maocode/transport/client'
import { Effect, Option, Schema } from 'effect'

/**
 * The served page's credential: `POST /web/login` trades the one-time code a `mao web login` link carries for a browser
 * session token, and the token is kept per origin in `localStorage` so a reload stays signed in. It is a credential, not
 * page state: nothing else writes it, and the service worker never caches it.
 *
 * The route's answer is the boundary: its JSON is decoded once here (`{ token, participant, expiresAt }`, the
 * `web.redeem` contract), so a page from an older build never trusts a shape it cannot read.
 */
const storageKey = 'maocode.session'

const LoginParticipant = Schema.Struct({ id: Schema.String, kind: Schema.String })

const Redeemed = Schema.Struct({ token: Schema.String, participant: LoginParticipant })

const StoredSession = Schema.Struct({ token: Schema.String, participant: LoginParticipant })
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
    const session: StoredSession = { token: decoded.value.token, participant: decoded.value.participant }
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
    Effect.catchTag('OperationDenied', error => Effect.succeed<SessionProblem>(error.operationId === uiContributions.id ? 'exposure' : 'unreachable')),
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

/** The login session this origin keeps, as one boundary: read, write, forget, trade a code for one, prove a kept one. */
export class LoginSession {
  static readonly stored = stored
  static readonly clear = clear
  static readonly signIn = signIn
  static readonly probe = probe
}
