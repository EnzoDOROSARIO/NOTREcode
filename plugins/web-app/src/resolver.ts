import type { Authenticated } from '@maocode/transport'
import { Unauthenticated } from '@maocode/transport'
import { migrate } from '@maocode/storage-sqlite'
import { Clock, Context, Effect, Layer, Option } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'
import { SqlClient } from 'effect/sql'
import { lastSeenEveryMillis, makeWebStore, migrations, type WebStore } from './store.ts'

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
}

export interface WebResolverOptions {
  /** The process's SQL client: the plugin's migrations run first, which is idempotent, so a host may call this alone. */
  readonly sql: SqlClient.SqlClient
  readonly now?: Effect.Effect<number> | undefined
  /** Reuse the host's digest instead of building another WebCrypto one. */
  readonly digest?: PlatformCrypto['digest'] | undefined
}

/** The platform's hashing and randomness: one build per process, shared by the plugin and a host wiring the resolver. */
const platformCrypto = Effect.gen(function* () {
  const services = yield* Layer.build(Layer.mergeAll(Digest.layerWebCrypto, SecureRandom.layerWebCrypto))
  return { digest: Context.get(services, Digest.Digest), random: Context.get(services, SecureRandom.SecureRandom) }
})
type PlatformCrypto = Effect.Success<typeof platformCrypto>

/** The session a token names, `null` once it is revoked or expired (or was never issued). */
const liveSession = (options: WebCredentialsOptions, token: string) =>
  Effect.gen(function* () {
    const hash = yield* options.hash(token)
    const at = yield* options.now
    const session = yield* options.store.byTokenHash(hash)
    if (session === null) return null
    if (session.revokedAt !== null || session.expiresAt <= at) return null
    yield* options.store.touchSession({ id: session.id, at, staleBefore: at - lastSeenEveryMillis })
    return session
  }).pipe(
    // A lookup that cannot read the row refuses the token (unauthenticated, never authenticated): a broken database must
    // not let a session through, and any other failure keeps its own path to the caller.
    Effect.catchTag('WebFailure', () => Effect.succeed(null)),
  )

/** The resolver the transport asks after `server.tokens` misses; `None` for an unknown, revoked or expired session. */
export const webCredentials =
  (options: WebCredentialsOptions) =>
  (token: string): Effect.Effect<Option.Option<Authenticated>> =>
    Effect.gen(function* () {
      const session = yield* liveSession(options, token)
      if (session === null) return Option.none()
      const recheck = Effect.gen(function* () {
        const again = yield* liveSession(options, token)
        if (again === null)
          return yield* new Unauthenticated({ reason: 'this browser session was revoked or expired; sign in again with a link from `mao web login`' })
      })
      return Option.some({ participant: session.participant, scope: {}, recheck })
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
      return webCredentials({
        store: makeWebStore(options.sql),
        hash: WebSessions.hash(digest),
        now: options.now ?? Clock.currentTimeMillis,
      })
    })
}
