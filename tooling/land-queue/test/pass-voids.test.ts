import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { Digest } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'
import { TestClock } from 'effect/testing'
import { Voids } from '../../cache/voids.ts'
import { PassVoids } from '../pass-voids.ts'

const layer = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, Digest.layerWebCrypto)
const hour = 60 * 60 * 1000

describe('the voids main-check owes', () => {
  it('names each red file once, and reads back the list it wrote', () => {
    assert.deepStrictEqual(PassVoids.filesOf(['x/a.test.ts > a > b', 'x/a.test.ts > c', 'y/b.test.ts']), ['x/a.test.ts', 'y/b.test.ts'])
    const voids = [{ host: 'm', file: 'x/a b.test.ts', at: 5 }]
    assert.deepStrictEqual(PassVoids.parse(PassVoids.format(voids)), voids)
    assert.deepStrictEqual(PassVoids.parse(''), [])
  })

  it('keeps the newest void per host and file, and drops one no stored pass can still need', () => {
    const now = 100 * hour
    const held = { host: 'm', file: 'a', at: now - 71 * hour }
    const newer = { host: 'm', file: 'a', at: now }
    const elsewhere = { host: 'c', file: 'a', at: now - 72 * hour - 4 * 60_000 }
    const spent = { host: 'c', file: 'b', at: now - 72 * hour - 6 * 60_000 }
    assert.deepStrictEqual(PassVoids.owed({ voids: [newer, held, elsewhere, spent], now }), [newer, elsewhere])
  })

  it('forgets only what was written: a newer red of the same file, added meanwhile, stays owed', () => {
    const written = { host: 'm', file: 'a', at: 5 }
    const newer = { host: 'm', file: 'a', at: 6 }
    const other = { host: 'c', file: 'a', at: 5 }
    assert.deepStrictEqual(PassVoids.without([written, other], [written]), [other])
    assert.deepStrictEqual(PassVoids.without([newer, other], [written]), [newer, other])
  })

  it.effect('drops a void only once every pass it covers is over its own life, so a host that was off for days stays safe', () =>
    Effect.gen(function* () {
      const at = 1000 * hour
      const covered = new Date(at + 5 * 60_000).toISOString()
      const isOwed = (now: number) => PassVoids.owed({ voids: [{ host: 'm', file: 'a', at }], now }).length === 1
      const lastNeeded = at + 72 * hour + 5 * 60_000

      // No store holds the void here, as on a host that never got it: only a pass's own age protects its gates.
      yield* TestClock.setTime(lastNeeded)
      assert.isTrue((yield* Voids.servable({ stores: [], file: 'a' }))(covered), 'still served, so the void is still needed')
      assert.isTrue(isOwed(lastNeeded))
      yield* TestClock.setTime(lastNeeded + 1)
      assert.isFalse((yield* Voids.servable({ stores: [], file: 'a' }))(covered), 'too old to serve without any void')
      assert.isFalse(isOwed(lastNeeded + 1))
    }).pipe(Effect.provide(layer)),
  )
})
