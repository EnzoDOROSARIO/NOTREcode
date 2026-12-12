import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { CacheUrls, CacheUrlsFile } from '../urls.ts'

const layer = NodeServices.layer

describe('cache endpoints', () => {
  it('splits a list on commas and whitespace, in order, without duplicates or trailing slashes', () => {
    assert.deepStrictEqual(CacheUrls.splitUrls(' https://a.example , https://b.example/  https://a.example '), ['https://a.example', 'https://b.example'])
    assert.deepStrictEqual(CacheUrls.splitUrls(''), [])
    assert.deepStrictEqual(CacheUrls.splitUrls(' , ,  '), [])
    assert.deepStrictEqual(CacheUrls.splitUrls('https://a.example,https://b.example'), ['https://a.example', 'https://b.example'])
  })

  it('builds one store per endpoint, in list order, named after its URL', () => {
    const stores = CacheUrls.remoteStores({ urls: ['https://a', 'https://b'], token: 't', team: 'notrecode', canWrite: true })
    assert.deepStrictEqual(
      stores.map(store => store.name),
      ['http:https://a', 'http:https://b'],
    )
    assert.deepStrictEqual(CacheUrls.remoteStores({ urls: [], token: 't', team: 'notrecode', canWrite: false }), [])
  })

  it('bounds one endpoint with NOTRECODE_CACHE_TIMEOUT_MS when it is a positive number', () => {
    assert.strictEqual(CacheUrls.readTimeoutOf({ NOTRECODE_CACHE_TIMEOUT_MS: '250' }), 250)
    assert.strictEqual(CacheUrls.readTimeoutOf({ NOTRECODE_CACHE_TIMEOUT_MS: '0' }), undefined)
    assert.strictEqual(CacheUrls.readTimeoutOf({ NOTRECODE_CACHE_TIMEOUT_MS: 'soon' }), undefined)
    assert.strictEqual(CacheUrls.readTimeoutOf({}), undefined)
  })

  it.effect('reads the ordered list first, the single URL as one endpoint, and the file last', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const many = yield* CacheUrls.cacheUrls({ environment: { NOTRECODE_CACHE_URLS: 'https://a , https://b' } })
        assert.deepStrictEqual(many, ['https://a', 'https://b'])
        const one = yield* CacheUrls.cacheUrls({ environment: { NOTRECODE_CACHE_URL: 'https://one' } })
        assert.deepStrictEqual(one, ['https://one'])
        const both = yield* CacheUrls.cacheUrls({ environment: { NOTRECODE_CACHE_URLS: 'https://a', NOTRECODE_CACHE_URL: 'https://one' } })
        assert.deepStrictEqual(both, ['https://a'], 'the list wins over the single URL')
        const none = yield* CacheUrls.cacheUrls({ environment: {} })
        assert.deepStrictEqual(none, [])
      }),
    ).pipe(Effect.provide(layer)),
  )

  it.effect('reads `urls` from the file NOTRECODE_CACHE_CONFIG names, and answers none when it is unreadable', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dir = yield* fs.makeTempDirectoryScoped()
        const file = path.join(dir, 'cache.json')
        yield* fs.writeFileString(file, JSON.stringify({ urls: ['https://file-a/', 'https://file-b'] }))
        const listed = yield* CacheUrls.cacheUrls({ environment: { NOTRECODE_CACHE_CONFIG: file } })
        assert.deepStrictEqual(listed, ['https://file-a', 'https://file-b'])
        const missing = yield* CacheUrls.cacheUrls({ environment: { NOTRECODE_CACHE_CONFIG: path.join(dir, 'absent.json') } })
        assert.deepStrictEqual(missing, [])
        yield* fs.writeFileString(file, '{"urls":"not a list"}')
        const malformed = yield* CacheUrls.cacheUrls({ environment: { NOTRECODE_CACHE_CONFIG: file } })
        assert.deepStrictEqual(malformed, [])
        assert.deepStrictEqual(Object.keys(CacheUrlsFile.fields), ['urls'])
      }),
    ).pipe(Effect.provide(layer)),
  )
})
