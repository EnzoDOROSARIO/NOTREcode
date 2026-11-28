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

const stale = { key: 'fixture-old.oldKnob', plugin: 'fixture-old', removalPassed: true }
const staleOf = (deprecated: NonNullable<DiffEntry['deprecated']>) => ({ ...stale, deprecated })

describe('mao config diff says a deprecated setting is going away', () => {
  it('names the date, the replacement and the reason, and speaks up once the removal date has passed', () => {
    const deprecated = { since: '2020-01-01', removeAfter: '2021-01-01', replacement: 'fixture-old.newKnob', reason: 'renamed' }
    assert.deepStrictEqual(deprecationLines(entry(deprecated), staleOf(deprecated)), [
      '    deprecated since 2020-01-01; removed after 2021-01-01; use fixture-old.newKnob — renamed',
      '    past its removal date: move it now (mao config unset fixture-old.oldKnob)',
    ])
  })

  it('omits the date and the replacement it does not have, and stays quiet before the removal date', () => {
    const deprecated = { since: '2026-01-01', reason: 'going away' }
    assert.deepStrictEqual(deprecationLines(entry(deprecated), undefined), ['    deprecated since 2026-01-01 — going away'])
    assert.deepStrictEqual(deprecationLines(entry({ since: '2026-01-01', removeAfter: '2999-01-01', reason: 'going away' }), undefined), [
      '    deprecated since 2026-01-01; removed after 2999-01-01 — going away',
    ])
  })

  it('says nothing about a setting with no deprecation', () => {
    assert.deepStrictEqual(deprecationLines(entry(undefined), undefined), [])
  })
})
