import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit, Option } from 'effect'
import { readEvidence } from '../src/checks/machine-handoff.ts'

/**
 * The machine-handoff check is what makes the two-machine journey run for real, so the evidence file it reads back is a
 * contract with `acceptance/test/machine-handoff.system.test.ts`: a field that drifted is a `CheckFailure` naming it and
 * the file, never a defect that ends the report, and never a row the check reads past. A pair of hosts is not available
 * here, which is exactly why the reader is proven on its own.
 */

/** One direction of the move, as the journey records it: `bytes`, `files`, `tookMs` and `checkpointAgeMs` are numbers. */
interface Row {
  readonly direction: string
  readonly from: string
  readonly to: string
  readonly verdict: string
  readonly bytes: number
  readonly files: number
  readonly tookMs: number
  readonly checkpointAgeMs: number
  readonly reasons?: ReadonlyArray<string> | undefined
}

const row = (direction: string, overrides: Partial<Row> = {}): Row => ({
  direction,
  from: 'alice-mac',
  to: 'bob-linux',
  verdict: 'moved',
  bytes: 4096,
  files: 12,
  tookMs: 900,
  checkpointAgeMs: 20,
  ...overrides,
})

const both = (reverse: Partial<Row> = {}): ReadonlyArray<Row> => [row('forward'), row('reverse', { from: 'bob-linux', to: 'alice-mac', ...reverse })]

const evidenceOf = (directions: ReadonlyArray<Row>, gates: Readonly<Record<string, boolean>>) =>
  JSON.stringify({ at: '2026-12-01T10:00:00.000Z', directions, gates })

/**
 * What a journey that wrote `bytes` as text instead of the number its record says leaves behind. The drift is the point,
 * so it is the one payload written by hand rather than built.
 */
const driftedBytes = `{"at":"2026-12-01T10:00:00.000Z","directions":[{"direction":"forward","from":"alice-mac","to":"bob-linux","verdict":"moved","bytes":"x","files":12,"tookMs":900,"checkpointAgeMs":20}],"gates":{"two-platforms":true}}`

const read = (text: string) => readEvidence({ text, where: 'handoff-2026-12-01.json' })

/** The failure a text ended with, having asserted it is a typed one: a defect would carry no error to find. */
const failureOf = (text: string) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(read(text))
    assert.isTrue(Exit.isFailure(exit), 'a drifted evidence file is a failure, not a pass')
    return Option.getOrThrow(Exit.findErrorOption(exit))
  })

describe('machine-handoff evidence', () => {
  it.effect('reads an evidence file that names both directions as moved, and returns its rows', () =>
    Effect.gen(function* () {
      const rows = yield* read(evidenceOf(both(), { 'two-platforms': true, 'safe-shutdown': true }))
      assert.deepStrictEqual(
        rows.map(row => row.direction),
        ['forward', 'reverse'],
      )
      assert.strictEqual(rows[0]?.bytes, 4096)
    }),
  )

  it.effect('fails a number that is not one, naming the file and the field, instead of dying on it', () =>
    Effect.gen(function* () {
      const failure = yield* failureOf(driftedBytes)
      assert.strictEqual(failure._tag, 'CheckFailure')
      assert.include(failure.message, 'handoff-2026-12-01.json')
      assert.include(failure.message, '["directions"][0]["bytes"]')
      assert.include(failure.hint ?? '', 'acceptance/test/machine-handoff.system.test.ts')
    }),
  )

  it.effect('fails evidence that names one direction as not both, saying how many it read', () =>
    Effect.gen(function* () {
      const failure = yield* failureOf(evidenceOf([row('forward')], { 'two-platforms': true }))
      assert.strictEqual(failure._tag, 'CheckFailure')
      assert.include(failure.message, 'names 1 direction(s), not both')
    }),
  )

  it.effect('fails a direction that did not move, carrying the verdict and why', () =>
    Effect.gen(function* () {
      const failure = yield* failureOf(evidenceOf(both({ verdict: 'blocked', reasons: ['the target was busy'] }), { 'two-platforms': true }))
      assert.strictEqual(failure._tag, 'CheckFailure')
      assert.include(failure.message, 'the reverse move ended blocked')
      assert.include(failure.message, 'the target was busy')
    }),
  )

  it.effect('fails evidence whose gates did not all hold, naming them', () =>
    Effect.gen(function* () {
      const failure = yield* failureOf(evidenceOf(both(), { 'two-platforms': true, 'safe-shutdown': false }))
      assert.strictEqual(failure._tag, 'CheckFailure')
      assert.include(failure.message, 'these gates did not hold: safe-shutdown')
    }),
  )
})
