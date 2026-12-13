import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { migrate } from '@notrecode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { isCacheKey } from '@notrecode/runtime-contracts/cache-key'
import { CacheInputInvalid, cacheDelete, cacheGet, cachePut, cacheStats, maxEntryCharacters as contractMaxCharacters } from './contracts.ts'
import { cacheEnroll, makeEnroller } from './enroll.ts'
import { exposures } from './exposures.ts'
import { CacheOptions, type CacheOptions as CacheOptionsType } from './settings.ts'
import { boundOf, makeStore, migrations } from './store.ts'

/**
 * The cache plugin: `cache.get`/`put`/`delete`/`stats` over this installation's SQLite table, one row per key. The server
 * profile mounts the R2 Worker's wire API in front of these operations (`packages/runtime/src/cache-mount.ts`), so a
 * machine with no R2 credentials still shares results with the fleet, and the trust rules stay `tooling/cache`'s: a
 * writer signs, a reader verifies against `trusted-keys.json`, and this plugin never decides a verdict.
 *
 * The key and body bounds are checked here as well as in the contract: a call through the kernel with a typed input skips
 * the decode, so a plugin that trusted it would store `../etc/passwd` as a key.
 */

/** The typed refusal a caller sees for a body over this installation's bound: nothing is stored. */
const bodyTooLarge = (limit: number) =>
  new CacheInputInvalid({
    message: `the entry is longer than this installation's ${limit}-character bound`,
    hint: 'Store only the verdict and the tail of the log (tooling/cache keeps 40 lines), not the whole task output.',
  })

/** The typed refusal for a key that is not one: a path would escape the row space the wire API promises. */
const keyInvalid = (key: string) =>
  new CacheInputInvalid({
    message: `"${key.slice(0, 80)}" is not a cache key`,
    hint: 'Send a hash or a task name: letters, digits, dot, dash and underscore, at most 200 characters.',
  })

export const cachePlugin = (options: CacheOptionsType = {}) =>
  definePlugin({
    id: 'cache',
    version: '0.1.0',
    operations: [cacheGet, cachePut, cacheDelete, cacheStats, cacheEnroll],
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(CacheOptions)(options)
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'cache', migrations })
      const store = makeStore({ sql, maxEntries: boundOf(settings.maxEntries) })
      const enroller = yield* makeEnroller({ sql })

      const limit = settings.maxEntryCharacters ?? contractMaxCharacters
      return [
        contribute(cacheGet).impl({
          name: 'sqlite',
          strength: 'default',
          // A key that could never have been stored is a miss, not an error: a lookup is always a value.
          run: input =>
            isCacheKey(input.key) ? store.get(input.key).pipe(Effect.map(entry => Option.getOrNull(Option.fromNullishOr(entry)))) : Effect.succeed(null),
        }),
        contribute(cachePut).impl({
          name: 'sqlite',
          strength: 'default',
          run: input =>
            !isCacheKey(input.key)
              ? Effect.fail(keyInvalid(input.key))
              : input.body.length > limit
                ? Effect.fail(bodyTooLarge(limit))
                : store.put({ key: input.key, body: input.body }),
        }),
        contribute(cacheDelete).impl({
          name: 'sqlite',
          strength: 'default',
          // A key that could never have been stored was never removed either: an answer, not an error.
          run: input => (isCacheKey(input.key) ? store.remove(input.key) : Effect.succeed({ removed: false })),
        }),
        contribute(cacheStats).impl({ name: 'sqlite', strength: 'default', run: () => store.stats() }),
        // The writer's key: its seed in the secret store, its public half in this installation's own row, which is what
        // makes a second `notre cache enroll` reprint the same line instead of rotating a key a gate already trusts.
        contribute(cacheEnroll).impl({ name: 'secret-store', strength: 'default', run: enroller.enroll }),
        whenLoaded(exposures),
      ]
    }),
  })
