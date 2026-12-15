import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Flakes, type FailureRun, type WaiverEntry } from '../src/flake-signature.ts'

/**
 * F1's proof bar: a red that passed the rerun in its own configuration does not refuse the line (and says which failure
 * it was); a red that fails twice refuses; a *different* assertion is a new signature no old entry covers; and an
 * expired, unowned or other-platform quarantine entry restores gating. Each case below is a fixture of what the runner
 * prints, so the decision is the only thing under test.
 */

const pairingTest = 'apps/tui/test/pairing.test.ts > the terminal pairing > shows its lease in the status line'

const run = (input: Partial<FailureRun> & { readonly kind: FailureRun['kind'] }): FailureRun => ({
  failed: [],
  messages: {},
  frames: {},
  platform: 'darwin',
  ...input,
})

const pairingFailed = run({
  kind: 'tests',
  failed: [pairingTest],
  messages: { [pairingTest]: 'no matching frame; last frame:\n┌─ threads 0 ───┐ ⌐ local idle' },
  frames: { [pairingTest]: ['at /Users/ada/dev/notrecode/apps/tui/test/harness.ts:159:45', 'at node:internal/timers:123:4'] },
})

const entryOf = (input: Partial<WaiverEntry>): WaiverEntry => ({
  file: 'apps/tui/test/pairing.test.ts',
  name: 'the terminal pairing > shows its lease in the status line',
  owner: 'web-ux lead',
  since: '2026-12-10',
  expires: '2026-12-17',
  platform: 'darwin',
  ceiling: 0.05,
  issue: 'plans/17-verification-debt.md Q19',
  ...input,
})

const signature = Flakes.signaturesOf(pairingFailed)[0]
if (signature === undefined) throw new Error('fixture')

const now = new Date('2026-12-14T04:00:00Z')

describe('the flake signature', () => {
  it.effect('folds what a rerun may legitimately change, and keeps what a person recognizes', () =>
    Effect.sync(() => {
      assert.strictEqual(Flakes.normalizeMessage('expected 3001 to be above 5000'), Flakes.normalizeMessage('expected 2998 to be above 5000'))
      assert.strictEqual(Flakes.normalizeMessage('waiting 30 s for data-3f2a9c1b'), Flakes.normalizeMessage('waiting 25 s for data-77aa01fe'))
      assert.include(Flakes.normalizeMessage('a 2026-12-14T04:00:00Z stamp'), 'a # stamp')
      assert.notStrictEqual(Flakes.normalizeMessage('expected 1 to be above 0'), Flakes.normalizeMessage('expected 1 to be below 0'))
      assert.strictEqual(Flakes.normalizeFrame('at /Users/ada/dev/notrecode/apps/tui/test/harness.ts:159:45'), 'apps/tui/test/harness.ts')
      assert.isUndefined(Flakes.normalizeFrame('at node:internal/timers:123:4'), 'an internal frame says nothing about the change')
    }),
  )

  it.effect('is a new signature when the assertion, the frames or the platform change', () =>
    Effect.sync(() => {
      const other = Flakes.signatureOf({
        test: pairingTest,
        message: 'no matching frame; last frame:\n┌─ other ─┐ local idle',
        frames: pairingFailed.frames[pairingTest],
        platform: 'darwin',
      })
      const linux = Flakes.signatureOf({
        test: pairingTest,
        message: pairingFailed.messages[pairingTest],
        frames: pairingFailed.frames[pairingTest],
        platform: 'linux',
      })
      assert.notStrictEqual(other.id, signature.id)
      assert.notStrictEqual(linux.id, signature.id)
      assert.strictEqual(
        Flakes.signatureOf({ test: pairingTest, message: pairingFailed.messages[pairingTest], frames: pairingFailed.frames[pairingTest], platform: 'darwin' })
          .id,
        signature.id,
      )
    }),
  )
})

describe('the retry decision', () => {
  it.effect('red then green on the same configuration is flaky evidence, never a refusal', () =>
    Effect.sync(() => {
      const [decision] = Flakes.decide({ first: pairingFailed, retry: run({ kind: 'tests' }) })
      assert.strictEqual(decision?._tag, 'flaky-waived')
      assert.strictEqual(decision?._tag === 'flaky-waived' ? decision.signature.id : '', signature.id, 'the exact signature is what gets recorded')
    }),
  )

  it.effect('red twice refuses: the rerun is the only thing that can waive it', () =>
    Effect.sync(() => {
      const [decision] = Flakes.decide({ first: pairingFailed, retry: pairingFailed })
      assert.strictEqual(decision?._tag, 'refused')
      assert.include(decision?._tag === 'refused' ? decision.reason : '', 'failed twice on the same configuration')
    }),
  )

  it.effect('red twice with the same signature red on the base is reported as a base red, not as this line', () =>
    Effect.sync(() => {
      const [decision] = Flakes.decide({ first: pairingFailed, retry: pairingFailed, base: pairingFailed })
      assert.strictEqual(decision?._tag, 'already-red-on-base')
    }),
  )

  it.effect('a rerun that fails the same test on a different assertion refuses: a new signature is a new failure', () =>
    Effect.sync(() => {
      const changed = run({
        kind: 'tests',
        failed: [pairingTest],
        messages: { [pairingTest]: 'expected the lease to be revoked' },
        frames: pairingFailed.frames,
      })
      const [decision] = Flakes.decide({ first: pairingFailed, retry: changed })
      assert.strictEqual(decision?._tag, 'refused')
      assert.include(decision?._tag === 'refused' ? decision.reason : '', 'different assertion')
    }),
  )

  it.effect('a rerun that could not run refuses, and a non-test check is never rerun at all', () =>
    Effect.sync(() => {
      const [missing] = Flakes.decide({ first: pairingFailed, retry: null })
      assert.strictEqual(missing?._tag, 'refused')
      const lint = run({ kind: 'lint', failed: ['apps/tui/src/runtime.ts'], messages: {} })
      const [never] = Flakes.decide({ first: lint, retry: run({ kind: 'lint' }) })
      assert.strictEqual(never?._tag, 'refused')
      assert.include(never?._tag === 'refused' ? never.reason : '', 'never the gate')
    }),
  )
})

describe('batch failure tolerance', () => {
  it.effect('a member that passed its rerun never leaves the batch, and one leaves only after three failures', () =>
    Effect.sync(() => {
      assert.strictEqual(Flakes.tolerance, 3)
      const removed = Flakes.removable([
        { id: 'flaked-once', failures: 1, passedOnRetry: true },
        { id: 'flaked-thrice', failures: 3, passedOnRetry: false },
        { id: 'twice', failures: 2, passedOnRetry: false },
        { id: 'passed-once', failures: 1, passedOnRetry: true },
      ])
      assert.deepStrictEqual([...removed], ['flaked-thrice'])
    }),
  )
})

describe('the quarantine waiver', () => {
  /** What a verdict says, as text: a refusal's own reason, or `waived`. */
  const reasonOf = (verdict: ReturnType<typeof Flakes.waivable>) => (verdict._tag === 'gated' ? verdict.reason : 'waived')
  const waived = (entry: WaiverEntry, extra: { failedOnBase?: boolean; failures?: number; runs?: number } = {}) =>
    Flakes.waivable({
      signature,
      entry,
      failedOnBase: extra.failedOnBase ?? true,
      evidence: { failures: extra.failures ?? 2, runs: extra.runs ?? 200 },
      now,
    })

  it.effect('waives the exact signature of an owned, unexpired entry inside its ceiling', () =>
    Effect.sync(() => {
      assert.strictEqual(waived(entryOf({ signature: signature.id }))._tag, 'waived')
    }),
  )

  it.effect('an entry with no owner restores gating', () =>
    Effect.sync(() => {
      const verdict = waived(entryOf({ signature: signature.id, owner: '  ' }))
      assert.include(verdict._tag === 'gated' ? verdict.reason : '', 'no owner')
    }),
  )

  it.effect('an expired entry restores gating', () =>
    Effect.sync(() => {
      const verdict = waived(entryOf({ signature: signature.id, since: '2026-11-20', expires: '2026-11-27' }))
      assert.include(verdict._tag === 'gated' ? verdict.reason : '', 'expired')
    }),
  )

  it.effect('an entry for another platform restores gating', () =>
    Effect.sync(() => {
      const verdict = waived(entryOf({ signature: signature.id, platform: 'linux' }))
      assert.include(verdict._tag === 'gated' ? verdict.reason : '', 'scoped to linux')
      assert.strictEqual(waived(entryOf({ signature: signature.id, platform: 'any' }))._tag, 'waived')
    }),
  )

  it.effect('an old signature never covers a new assertion', () =>
    Effect.sync(() => {
      const shifted = Flakes.signatureOf({
        test: pairingTest,
        message: 'expected the lease to be revoked',
        frames: pairingFailed.frames[pairingTest],
        platform: 'darwin',
      })
      const verdict = Flakes.waivable({
        signature: shifted,
        entry: entryOf({ signature: signature.id }),
        failedOnBase: true,
        evidence: { failures: 2, runs: 200 },
        now,
      })
      assert.include(verdict._tag === 'gated' ? verdict.reason : '', 'new assertion is a new failure')
    }),
  )

  it.effect('a rate past the entry ceiling, a missing expiry or no baseline restores gating', () =>
    Effect.sync(() => {
      assert.include(reasonOf(waived(entryOf({ signature: signature.id }), { failures: 60, runs: 200 })), 'past the entry')
      assert.include(reasonOf(waived(entryOf({ signature: signature.id, expires: undefined }))), 'no expiry')
      assert.include(reasonOf(waived(entryOf({ signature: signature.id }), { failedOnBase: false })), 'without the patch')
      assert.include(reasonOf(waived(entryOf({ signature: signature.id, ceiling: 0.5 }))), 'ceiling')
    }),
  )
})

describe('the verdict the gate records', () => {
  const failedTwice = { _tag: 'refused', signature, reason: 'it failed twice on the same configuration, and the base does not reproduce it' } as const
  const now = new Date('2026-12-14T04:00:00Z')
  const entry = entryOf({ signature: signature.id })

  it.effect('a second failure with a covering entry is quarantined, never passed', () =>
    Effect.sync(() => {
      const verdict = Flakes.qualify({ decision: failedTwice, quarantine: [entry], evidence: { failures: 2, runs: 200 }, now })
      assert.strictEqual(verdict._tag, 'waived')
      assert.strictEqual(verdict._tag === 'waived' ? verdict.evidence : '', 'quarantined')
    }),
  )

  it.effect('an expired entry refuses the second failure', () =>
    Effect.sync(() => {
      const verdict = Flakes.qualify({
        decision: failedTwice,
        quarantine: [{ ...entry, since: '2026-11-20', expires: '2026-11-27' }],
        evidence: { failures: 2, runs: 200 },
        now,
      })
      assert.strictEqual(verdict._tag, 'refused')
      assert.include(verdict._tag === 'refused' ? verdict.reason : '', 'expired')
    }),
  )

  it.effect('the rerun pass is its own evidence, and a base red is never counted as a waiver', () =>
    Effect.sync(() => {
      const waived = Flakes.qualify({ decision: { _tag: 'flaky-waived', signature }, quarantine: [], evidence: { failures: 2, runs: 200 }, now })
      assert.strictEqual(waived._tag === 'waived' ? waived.evidence : '', 'rerun-passed')
      const base = Flakes.qualify({ decision: { _tag: 'already-red-on-base', signature }, quarantine: [], evidence: { failures: 2, runs: 200 }, now })
      assert.strictEqual(base._tag, 'already-red-on-base')
    }),
  )
})
