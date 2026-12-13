import type { NotrecodeConfig } from './config.ts'
import { cacheTokenSources } from '@notrecode/cache/settings'
import { Effect, Redacted } from 'effect'
import { Secrets } from './secrets.ts'

/**
 * The bearer tokens the mounted `/v8/artifacts` route accepts, resolved once per config apply from the aliases the cache
 * plugin's settings name (`plugins/cache/src/settings.ts`). Both are `secret:` references, resolved server-side, so the
 * values only exist in this process's memory: the route compares them and never returns or logs them.
 *
 * There is no fallback to this installation's owner credential. `secret:SERVER_OWNER` carries `@ui` and `@admin`, and a
 * machine that writes a cached pass has no business holding it: with no `cache.writeToken` the route refuses every write
 * and says which two commands give a writer a key of its own (`cacheWriteTokenMissing`).
 */
export interface CacheTokens {
  readonly readToken: string | undefined
  readonly writeToken: string | undefined
}

/**
 * Both tokens for the mounted route, or `undefined` when the cache built-in is off: an installation that does not share
 * results serves no cache route at all, so a client gets the transport's own answer rather than a dead cache endpoint.
 */
export const cacheTokensOf = (config: NotrecodeConfig): Effect.Effect<CacheTokens | undefined, never, Secrets> => {
  const sources = cacheTokenSources(config.plugins.builtin['cache'])
  if (sources === undefined) return Effect.succeed(undefined)
  const resolved = (ref: string | undefined): Effect.Effect<string | undefined, never, Secrets> =>
    ref === undefined
      ? Effect.succeed(undefined)
      : Effect.flatMap(Secrets, secrets => secrets.resolve(ref)).pipe(
          Effect.map(Redacted.value),
          Effect.orElseSucceed(() => undefined),
        )
  return Effect.gen(function* () {
    const readToken = yield* resolved(sources.readToken)
    const writeToken = yield* resolved(sources.writeToken)

    return { readToken, writeToken } satisfies CacheTokens
  })
}
