import { assert, describe, it } from '@effect/vitest'
import { bundleStores } from '../build-bundle.ts'

/**
 * The bundle lane reads from the same ordered endpoint list the task cache does, so a fleet whose coordinator host moved
 * keeps restoring and publishing. This pins the wiring: one manifest store and one blob store per endpoint, in list
 * order, after this machine's own directory — the shape `buildBundle` fans a write out to and takes a first answer from.
 */
describe('cache bundle endpoints', () => {
  it('reads and writes one manifest store and one blob store per endpoint, after the local copy', () => {
    const stores = bundleStores({
      directory: '/tmp/bundle-store',
      urls: ['https://cache-a.test', 'https://cache-b.test'],
      token: 't',
      team: 'notrecode',
      canWrite: true,
      readTimeoutMs: 250,
    })
    assert.deepStrictEqual(
      stores.manifests.map(store => store.name),
      ['local:/tmp/bundle-store', 'http:https://cache-a.test', 'http:https://cache-b.test'],
    )
    assert.deepStrictEqual(
      stores.blobs.map(store => store.name),
      ['local:/tmp/bundle-store', 'http:https://cache-a.test', 'http:https://cache-b.test'],
    )
  })

  it('uses only the local copy when no endpoint is configured', () => {
    const stores = bundleStores({ directory: '/tmp/bundle-offline', urls: [], token: '', team: 'notrecode', canWrite: false, readTimeoutMs: undefined })
    assert.deepStrictEqual(
      stores.manifests.map(store => store.name),
      ['local:/tmp/bundle-offline'],
    )
    assert.deepStrictEqual(
      stores.blobs.map(store => store.name),
      ['local:/tmp/bundle-offline'],
    )
  })
})
