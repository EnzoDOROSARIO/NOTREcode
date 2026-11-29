import type { Authenticated } from '@maocode/transport'
import { Unauthenticated } from '@maocode/transport'
import { migrate } from '@maocode/storage'
import { Clock, Context, Effect, Layer, Option } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'
import { SqlClient } from 'effect/sql'
import { idleAtOf, lastSeenEveryMillis, type LiveSession, makeWebStore, migrations, type WebStore } from './store.ts'

/**
 * A browser session as the transport's credential resolver: the runtime asks it after `server.tokens` misses, so the
 * server's exposure still decides what the browser may call, and the session never widens it. `recheck` re-reads the
 * row before every call on the connection it opened, so `web.revoke` cuts a live socket on its next call.
 */

export interface WebCredentialsOptions {
  readonly store: WebStore
  /** SHA-256 hex of the presented token: the same hash the store keyed the session by. */
  readonly hash: (value: string) => Effect.Effect<string>
  readonly now: Effect.Effect<number>
  /**
   * Hours a session may go unused before its token is refused (`plugins.builtin.web-app.config.sessionIdleHours`);
   * `undefined` — the default — means no idle window, so a session lives until it expires however long it sits unused.
   */
  readonly idleHours?: number | undefined
  /**
   * The operations one ceiling name stands for, like `@guest` and its group. A session whose stored ceiling name this
   * does not resolve is refused: a host that wired no ceiling resolver must not turn a capped session into a wide one.
   */
  readonly ceilingOf?: (name: string) => ReadonlySet<string> | undefined
}

export interface WebResolverOptions {
  /** The process's SQL client: the plugin's migrations run first, which is idempotent, so a host may call this alone. */
  readonly sql: SqlClient.SqlClient
  readonly now?: Effect.Effect<number> | undefined
  /** The idle window to enforce, in hours; omitted means no idle window. */
  readonly idleHours?: number | undefined
  /** Reuse the host's digest instead of building another WebCrypto one. */
  readonly digest?: PlatformCrypto['digest'] | undefined
  /** The ceiling a session's stored name maps to (the `@guest` group), read per call like the exposure it caps. */
  readonly ceilingOf?: ((name: string) => ReadonlySet<string> | undefined) | undefined
}

/** `WebCredentialsOptions` with its optionals writable, so the host's own answer is added only when it gave one. */
type MutableCredentials = { -readonly [Key in keyof WebCredentialsOptions]: WebCredentialsOptions[Key] }

/** The platform's hashing and randomness: one build per process, shared by the plugin and a host wiring the resolver. */
const platformCrypto = Effect.gen(function* () {
  const services = yield* Layer.build(Layer.mergeAll(Digest.layerWebCrypto, SecureRandom.layerWebCrypto))
  return { digest: Context.get(services, Digest.Digest), random: Context.get(services, SecureRandom.SecureRandom) }
})
type PlatformCrypto = Effect.Success<typeof platformCrypto>

/** The hint a person reads when their browser was signed out for sitting unused; names the window and the way back. */
const idleHint = (hours: number) => `signed out after ${String(hours)} hour${hours === 1 ? '' : 's'} idle; open the link again or run \`mao web login\``

/**
 * What one presented token names right now: the live session, the session an idle window has ended (`Idle`, so the
 * person learns why), or nothing at all (unknown, revoked or expired).
 */
type Resolution = { readonly _tag: 'Live'; readonly session: LiveSession } | { readonly _tag: 'Idle'; readonly hours: number } | { readonly _tag: 'Ended' }

/** The session a token names, once it is revoked, expired or past its idle window it resolves to nothing. */
const liveSession = (options: WebCredentialsOptions, token: string): Effect.Effect<Resolution> =>
  Effect.gen(function* () {
    const hash = yield* options.hash(token)
    const at = yield* options.now
    const session = yield* options.store.byTokenHash(hash)
    if (session === null) return { _tag: 'Ended' } as const
    if (session.revokedAt !== null || session.expiresAt <= at) return { _tag: 'Ended' } as const
    // An unused session is a door nobody is watching: past the window it is refused, and still listed until swept.
    const idleAt = idleAtOf(session, options.idleHours)
    if (idleAt !== null && at > idleAt) return { _tag: 'Idle', hours: options.idleHours ?? 0 } as const
    yield* options.store.touchSession({ id: session.id, at, staleBefore: at - lastSeenEveryMillis })
    return { _tag: 'Live', session } as const
  }).pipe(
    // A lookup that cannot read the row refuses the token (unauthenticated, never authenticated): a broken database must
    // not let a session through, and any other failure keeps its own path to the caller.
    Effect.catchTag('WebFailure', () => Effect.succeed<Resolution>({ _tag: 'Ended' })),
  )

/** The ceiling a session's stored name stands for; a name the host does not resolve refuses the session (fail closed). */
const ceilingOfSession = (options: WebCredentialsOptions, ceiling: string | null): ReadonlySet<string> | undefined | null =>
  ceiling === null ? undefined : (options.ceilingOf?.(ceiling) ?? null)

/** The resolver the transport asks after `server.tokens` misses; `None` for an unknown, revoked or expired session. */
export const webCredentials =
  (options: WebCredentialsOptions) =>
  (token: string): Effect.Effect<Option.Option<Authenticated>> =>
    Effect.gen(function* () {
      const resolve = () =>
        Effect.gen(function* () {
          const found = yield* liveSession(options, token)
          if (found._tag !== 'Live') return found
          const ceiling = ceilingOfSession(options, found.session.ceiling)
          // A capped session whose ceiling name nobody resolves is refused, never admitted with the server's exposure.
          if (ceiling === null) return { _tag: 'Ended' } as const
          return { _tag: 'Live', session: found.session, ceiling } as const
        })
      const found = yield* resolve()
      if (found._tag !== 'Live') return Option.none()
      const recheck = Effect.gen(function* () {
        const again = yield* resolve()
        if (again._tag === 'Idle') return yield* new Unauthenticated({ reason: idleHint(again.hours) })
        if (again._tag === 'Ended')
          return yield* new Unauthenticated({ reason: 'this browser session was revoked or expired; sign in again with a link from `mao web login`' })
      })
      const base: Authenticated = { participant: found.session.participant, scope: {}, recheck }
      return Option.some(found.ceiling === undefined ? base : { ...base, ceiling: found.ceiling })
    })

/**
 * The pieces a host needs to wire browser sessions, in one place: the platform crypto, the hash the two tables are
 * keyed by, and the resolver itself (with the migrations it depends on).
 */
export class WebSessions {
  static readonly crypto = platformCrypto

  /** SHA-256 hex of a secret (a login code or a session token). */
  static readonly hash =
    (digest: PlatformCrypto['digest']) =>
    (value: string): Effect.Effect<string> =>
      digest.digestHex(Digest.sha256, new TextEncoder().encode(value))

  /** The resolver a host wires after `server.tokens` misses, without knowing how a session is stored. */
  static readonly fromSql = (options: WebResolverOptions) =>
    Effect.gen(function* () {
      yield* migrate({ plugin: 'web-app', migrations })
      const digest = options.digest ?? (yield* WebSessions.crypto).digest
      const credentials: MutableCredentials = {
        store: makeWebStore(options.sql),
        hash: WebSessions.hash(digest),
        now: options.now ?? Clock.currentTimeMillis,
      }
      if (options.idleHours !== undefined) credentials.idleHours = options.idleHours
      if (options.ceilingOf !== undefined) credentials.ceilingOf = options.ceilingOf
      return webCredentials(credentials)
    })
}
