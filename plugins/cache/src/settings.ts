import { Schema } from 'effect'
import { defaultMaxEntries, maxEntryCharacters } from './contracts.ts'

/** `secret:ALIAS`, resolved server-side by the runtime's Secrets; the value never reaches config, a log or a response. */
const SecretRef = Schema.String.check(
  Schema.isPattern(/^secret:[A-Za-z0-9_]+$/u, { message: 'a secret reference such as secret:CACHE_WRITE_TOKEN, never the credential itself' }),
)

/**
 * The fleet coordinator's result cache (`cache.*`): the same entries the R2 Worker serves, stored in this installation's
 * SQLite database and reachable over `mao serve` by every machine on the tailnet. Off by default: a local machine reads
 * its own directory store, and sharing results with the fleet is a server's decision.
 *
 * `mao serve` mounts Turborepo's `/v8/artifacts/:hash` (GET/HEAD/PUT) beside the transport, so a client that speaks the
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
  /** The write token `PUT /v8/artifacts` requires, as a `secret:ALIAS` reference. Unset: every write is refused. */
  writeToken: Schema.optionalKey(SecretRef).annotate({
    description: 'The write token `PUT /v8/artifacts` requires, as a `secret:ALIAS` reference. Unset: every write is refused.',
  }),
  /** The read token `GET`/`HEAD /v8/artifacts` requires, as a `secret:ALIAS` reference. Unset: reads are open. */
  readToken: Schema.optionalKey(SecretRef).annotate({
    description: 'The read token `GET`/`HEAD /v8/artifacts` requires, as a `secret:ALIAS` reference. Unset: reads are open.',
  }),
})
export type CacheOptions = typeof CacheOptions.Type

/** The operations the coordinator serves, as ids: a server profile adds them to its transport exposure. */
export const cacheOperationIds: ReadonlyArray<string> = ['cache.get', 'cache.put', 'cache.delete', 'cache.stats']

/** One line about the bounds, for a README, a doctor finding or the catalog page. */
export const describeCacheBound = (options: CacheOptions): string =>
  `${options.maxEntries ?? defaultMaxEntries} entries of at most ${options.maxEntryCharacters ?? maxEntryCharacters} characters`
