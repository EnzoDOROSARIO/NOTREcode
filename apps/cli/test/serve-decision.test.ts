import { assert, describe, it } from '@effect/vitest'
import { servingDecision } from '../src/serve-decision.ts'
import { relationOf } from '../src/shared-server/build-id.ts'

/**
 * What one `notre serve` does with the server its home already runs (owner, 2026-12-11): the same build is opened (address
 * and a one-use link), any other build is replaced through the zero-downtime takeover, older or newer alike, and
 * `--restart` replaces even the same build (the one case with no automatic trigger: a wedged server).
 */
describe('notre serve on a home that already serves', () => {
  it('opens the same build', () => {
    assert.strictEqual(servingDecision({ relation: 'same', restart: false }), 'open')
  })

  it('replaces an older build', () => {
    assert.strictEqual(servingDecision({ relation: 'older', restart: false }), 'replace')
  })

  it('replaces a newer build: the build this command runs is the one asked for', () => {
    assert.strictEqual(servingDecision({ relation: 'newer', restart: false }), 'replace')
  })

  it('replaces a build no timestamp orders (a source run against a bundle)', () => {
    assert.strictEqual(servingDecision({ relation: 'different', restart: false }), 'replace')
  })

  it('--restart replaces the same build', () => {
    assert.strictEqual(servingDecision({ relation: 'same', restart: true }), 'replace')
  })

  it('one source checkout at another commit is another build', () => {
    const checkout = 'source-0123456789abcdef'
    assert.strictEqual(relationOf({ mine: checkout, theirs: checkout, mineCommit: 'aaaaaaaaaaaa1111', theirsCommit: 'bbbbbbbbbbbb' }), 'different')
    assert.strictEqual(relationOf({ mine: checkout, theirs: checkout, mineCommit: 'aaaaaaaaaaaa1111', theirsCommit: 'aaaaaaaaaaaa' }), 'same')
    assert.strictEqual(
      relationOf({ mine: checkout, theirs: checkout, mineCommit: undefined, theirsCommit: 'aaaaaaaaaaaa' }),
      'same',
      'an unread commit is not a difference',
    )
  })
})
