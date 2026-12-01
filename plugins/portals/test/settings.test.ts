import { assert, describe, it } from '@effect/vitest'
import { settingsOf } from '../src/settings.ts'

/**
 * `settingsOf` resolves the plugin config the operations read. A lifetime nobody named must always be one the
 * operations accept, otherwise `portals.open` without `--ttl-seconds` is refused by the maximum that same config sets.
 */

describe('settingsOf', () => {
  it('keeps the 8-hour default when nothing is configured', () => {
    assert.strictEqual(settingsOf({}).defaultTtlSeconds, 28_800)
    assert.strictEqual(settingsOf({}).maxTtlSeconds, 604_800)
  })

  it('an unset default lifetime never exceeds the maximum', () => {
    assert.strictEqual(settingsOf({ maxTtlSeconds: 3_600 }).defaultTtlSeconds, 3_600)
  })

  it('leaves an explicit default lifetime alone, even past the maximum', () => {
    assert.strictEqual(settingsOf({ maxTtlSeconds: 3_600, defaultTtlSeconds: 7_200 }).defaultTtlSeconds, 7_200)
  })
})
