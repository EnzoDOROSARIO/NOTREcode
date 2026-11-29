import { Schema } from 'effect'
import { CacheOptions } from './settings.ts'

/**
 * The two `secret:` aliases the mounted `/v8/artifacts` route compares its bearer tokens against, read from this
 * installation's `cache` settings (`plugins.builtin.cache`). The runtime resolves these references server-side; the values
 * never reach this module, a response or a log.
 *
 * The write token is the installation's own, with no fallback: `secret:SERVER_OWNER` is the credential `mao serve` mints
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
  hint: "Store a key for this installation with `mao secrets set CACHE_WRITE_TOKEN` (paste or pipe a long random key: it stays on this machine), then point the cache at it with `mao config set cache.writeToken 'secret:CACHE_WRITE_TOKEN'`.",
} as const
