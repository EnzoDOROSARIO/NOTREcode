// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Fiber } from 'effect'
import { loadCatalog, readCatalogCache } from '../src/ui/catalog-cache.ts'
import type { PickerCatalog } from '../src/ui/picker-rows.ts'

const catalogWith = (id: string): PickerCatalog => ({
  agents: [],
  models: [{ id, provider: 'scripted', available: true, price: null }],
  accounts: [],
})

describe('the model picker catalog cache', () => {
  it.effect('keeps a catalog per host and shares it across pickers and reloads', () =>
    Effect.gen(function* () {
      const kept = catalogWith('scripted/kept')
      const outcome = yield* loadCatalog({
        host: 'cache-host',
        read: false,
        readModels: false,
        load: Effect.succeed({ ok: true as const, catalog: kept }),
      })
      assert.deepStrictEqual(outcome, { ok: true, catalog: kept })
      assert.deepStrictEqual(readCatalogCache('cache-host'), kept)
      assert.isUndefined(readCatalogCache('another-host'))
      const stored = Array.from({ length: globalThis.localStorage.length }, (_, index) => globalThis.localStorage.key(index) ?? '').find(key =>
        key.includes('cache-host'),
      )
      assert.include(stored ?? '', 'cache-host', 'the kept catalog reaches localStorage for a reload or another tab')
    }),
  )

  it.effect('two pickers asking at once share one request and get its answer', () =>
    Effect.gen(function* () {
      const kept = catalogWith('scripted/one')
      const started = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      let requests = 0
      const load = Effect.gen(function* () {
        yield* Effect.sync(() => {
          requests += 1
        })
        yield* Deferred.succeed(started, undefined)
        yield* Deferred.await(release)

        return { ok: true as const, catalog: kept }
      })
      const input = { host: 'dedupe-host', read: false, readModels: false, load }
      const first = yield* Effect.forkChild(loadCatalog(input), { startImmediately: true })
      yield* Deferred.await(started)
      const second = yield* Effect.forkChild(loadCatalog(input), { startImmediately: true })
      yield* Deferred.succeed(release, undefined)
      const [left, right] = yield* Effect.all([Fiber.join(first), Fiber.join(second)], { concurrency: 2 })
      assert.strictEqual(requests, 1)
      assert.deepStrictEqual(left, { ok: true, catalog: kept })
      assert.deepStrictEqual(right, { ok: true, catalog: kept })
    }),
  )

  it.effect('a complete read survives a later base refresh and a failed refresh keeps the last catalog', () =>
    Effect.gen(function* () {
      const complete = catalogWith('scripted/full')
      const base = catalogWith('scripted/base')
      yield* loadCatalog({
        host: 'complete-host',
        read: true,
        readModels: false,
        load: Effect.succeed({ ok: true as const, catalog: complete }),
      })
      yield* loadCatalog({
        host: 'complete-host',
        read: false,
        readModels: false,
        load: Effect.succeed({ ok: true as const, catalog: base }),
      })
      assert.deepStrictEqual(readCatalogCache('complete-host'), complete)
      yield* loadCatalog({
        host: 'complete-host',
        read: false,
        readModels: false,
        load: Effect.succeed({ ok: false as const, message: 'slow host' }),
      })
      assert.deepStrictEqual(readCatalogCache('complete-host'), complete)
    }),
  )
})
