import { secretReferenceFormat } from '@notrecode/runtime-contracts/secret-reference'
import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Schema } from 'effect'

/** `secret:ALIAS`, resolved server-side by the runtime's Secrets; the value never reaches config, a log or a response. */
const SecretRef = Schema.String.check(
  Schema.isPattern(/^secret:[A-Za-z0-9_]+$/u, { message: 'a secret reference such as secret:CACHE_WRITE_TOKEN, never the credential itself' }),
).annotate({ format: secretReferenceFormat, [settingKindKey]: 'secret' })

/**
 * The fleet coordinator's result cache (`cache.*`): the same entries the R2 Worker serves, stored in this installation's
 * SQLite database and reachable over `notre serve` by every machine on the tailnet. Off by default: a local machine reads
 * its own directory store, and sharing results with the fleet is a server's decision.
 *
 * `notre serve` mounts Turborepo's `/v8/artifacts/:hash` (GET/HEAD/PUT) beside the transport, so a client that speaks the
 * Worker's API speaks this one too: `tooling/cache`'s `httpStore` is the only client code, and it is the same code.
 *
 * This module is schema-only, so a boot that leaves the entry off never evaluates the plugin.
 */
export const CacheOptions = Schema.Struct({
  /** Entries this installation keeps; the oldest is evicted past it. Default 20 000. */
  maxEntries: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 }))).annotate({
    description: 'Entries this installation keeps; the oldest is evicted past it. Default 20 000.',
  }),
  /** Characters one entry may hold. Default 524 288: a verdict plus the tail of a log, never an artifact. */
  maxEntryCharacters: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: 8 * 1024 * 1024 }))).annotate({
    description: 'Characters one entry may hold. Default 524 288: a verdict plus the tail of a log, never an artifact.',
  }),
  /**
   * The write token `PUT /v8/artifacts` requires, as a `secret:ALIAS` reference. Unset: every write is refused, and the
   * owner credential (`secret:SERVER_OWNER`) is never accepted in its place. A key of the installation's own:
   * `notre secrets set CACHE_WRITE_TOKEN`, then point this at `secret:CACHE_WRITE_TOKEN`.
   */
  writeToken: Schema.optionalKey(SecretRef).annotate({
    description:
      'The write token `PUT /v8/artifacts` requires, as a `secret:ALIAS` reference. Unset: every write is refused, and the owner credential (secret:SERVER_OWNER) is never accepted in its place: store a key with `notre secrets set CACHE_WRITE_TOKEN` and point this at secret:CACHE_WRITE_TOKEN.',
  }),
  /** The read token `GET`/`HEAD /v8/artifacts` requires, as a `secret:ALIAS` reference. Unset: reads are open. */
  readToken: Schema.optionalKey(SecretRef).annotate({
    description: 'The read token `GET`/`HEAD /v8/artifacts` requires, as a `secret:ALIAS` reference. Unset: reads are open.',
  }),
})
export type CacheOptions = typeof CacheOptions.Type

/**
 * The two `secret:` aliases the mounted `/v8/artifacts` route compares its bearer tokens against, read from this
 * installation's `cache` settings (`plugins.builtin.cache`). The runtime resolves these references server-side; the values
 * never reach this module, a response or a log.
 *
 * The write token is the installation's own, with no fallback: `secret:SERVER_OWNER` is the credential `notre serve` mints
 * for the owner, it carries `@ui` and `@admin`, and handing it to every machine that writes a cached pass is how a fleet
 * writer ends up holding the owner's authority. An installation that wants writers enrols a key of its own.
 */
export interface CacheTokenSources {
  /** The read token `GET`/`HEAD` needs once resolved. Absent leaves reads open. */
  readonly readToken: string | undefined
  /** The write token `PUT` needs once resolved. Absent refuses every write. */
  readonly writeToken: string | undefined
}

/**
 * The aliases this installation's cache settings name, or `undefined` when the entry is off or not configured at all: an
 * installation that does not share results serves no cache route, so a client gets the transport's own answer rather than
 * a dead cache endpoint.
 */
export const cacheTokenSources = (
  entry: { readonly enabled?: boolean | undefined; readonly config?: Schema.Json | undefined } | undefined,
): CacheTokenSources | undefined => {
  if (entry?.enabled !== true) return undefined
  const decoded = Schema.decodeUnknownOption(CacheOptions)(entry.config ?? {})
  const settings = decoded._tag === 'Some' ? decoded.value : undefined
  return { readToken: settings?.readToken, writeToken: settings?.writeToken }
}

/**
 * What a `PUT` is told when no cache write token is configured: refused (`500`, not a silent open cache), naming the two
 * commands that give a writer a key of its own. The key is a per-machine credential, so it is stored on this installation
 * and pointed at, never handed out: a fleet writer gets no authority beyond filling the cache.
 */
export const cacheWriteTokenMissing = {
  error: 'this installation configures no cache write token (cache.writeToken), so a fleet write cannot be cached',
  hint: "Store a key for this installation with `notre secrets set CACHE_WRITE_TOKEN` (paste or pipe a long random key: it stays on this machine), then point the cache at it with `notre config set cache.writeToken 'secret:CACHE_WRITE_TOKEN'`.",
} as const
