import { assert, describe, it } from '@effect/vitest'
import type { DiffEntry } from '@maocode/config/contracts'
import { deprecationLines } from '@maocode/config/cli/config'

const entry = (deprecated: DiffEntry['deprecated']): DiffEntry => {
  const base = {
    key: 'fixture-old.oldKnob',
    value: 1,
    default: null,
    hasDefault: false,
    source: 'installation' as const,
    layers: [],
    apply: 'live' as const,
  }
  return deprecated === undefined ? base : { ...base, deprecated }
}

describe('mao config diff says a deprecated setting is going away', () => {
  it('names when it started, the replacement and the reason', () => {
    const deprecated = { since: '2020-01-01', replacement: 'fixture-old.newKnob', reason: 'renamed' }
    assert.deepStrictEqual(deprecationLines(entry(deprecated)), ['    deprecated since 2020-01-01; use fixture-old.newKnob — renamed'])
  })

  it('omits the replacement it does not have', () => {
    assert.deepStrictEqual(deprecationLines(entry({ since: '2026-01-01', reason: 'going away' })), ['    deprecated since 2026-01-01 — going away'])
  })

  it('says nothing about a setting with no deprecation', () => {
    assert.deepStrictEqual(deprecationLines(entry(undefined)), [])
  })
})
