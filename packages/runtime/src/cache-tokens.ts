import type { MaocodeConfig } from './config.ts'
import { CacheOptions } from '@maocode/cache/settings'
import { Effect, Redacted, Schema } from 'effect'
import { Secrets } from './secrets.ts'

/**
 * The bearer tokens the mounted `/v8/artifacts` route accepts, resolved once per config apply. Both are `secret:` aliases
 * in the cache built-in's config and are resolved server-side, so the values only exist in this process's memory: the
 * route compares them and never returns or logs them.
 *
 * With no `writeToken` configured a serving installation mints one from its owner credential (`secret:SERVER_OWNER`, the
 * token `mao serve` writes), so enabling the cache needs no extra step; `writeToken: none` would be a deployment with no
 * writers, and there is no such thing as a cache nothing can fill.
 */
export interface CacheTokens {
  readonly readToken: string | undefined
  readonly writeToken: string | undefined
}

/** The `secret:ALIAS` reference for this installation's write token: its owner credential unless the config names another. */
const defaultCacheWriteTokenRef = 'secret:SERVER_OWNER'

const enabled = (config: MaocodeConfig) => config.plugins.builtin['cache']?.enabled === true

const settingsOf = (config: MaocodeConfig) => {
  const decoded = Schema.decodeUnknownOption(CacheOptions)(config.plugins.builtin['cache']?.config ?? {})
  return decoded._tag === 'Some' ? decoded.value : undefined
}

/**
 * Both tokens for the mounted route, or `undefined` when the cache built-in is off: an installation that does not share
 * results serves no cache route at all, so a client gets the transport's own answer rather than a dead cache endpoint.
 */
export const cacheTokensOf = (config: MaocodeConfig): Effect.Effect<CacheTokens | undefined, never, Secrets> => {
  if (!enabled(config)) return Effect.succeed(undefined)
  const settings = settingsOf(config)
  const resolved = (ref: string) =>
    Effect.flatMap(Secrets, secrets => secrets.resolve(ref)).pipe(
      Effect.map(Redacted.value),
      Effect.orElseSucceed(() => undefined),
    )
  return Effect.gen(function* () {
    const readToken = settings?.readToken === undefined ? undefined : yield* resolved(settings.readToken)
    const writeToken = yield* resolved(settings?.writeToken ?? defaultCacheWriteTokenRef)
    return { readToken, writeToken } satisfies CacheTokens
  })
}
