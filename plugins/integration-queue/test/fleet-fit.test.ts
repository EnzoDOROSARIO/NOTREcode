import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { type GateFitBook, type GateRecord, GateFitRules, GateFits } from '../src/landing-fit.ts'

/**
 * The gate-time book (integration-queue R2, the batch budget): the fit `landq.sh fit` writes to `gate-fit.json`, what a
 * batch prices each line with, and the per-lander split the host join gives. Pure rules plus one file round trip; the
 * `fit` command itself is proved on the live queue.
 */

const record = (sha: string, seconds: number, branch = 'l-x', at = '2026-12-14 10:00:00'): GateRecord => ({
  at,
  lines: [branch],
  sha,
  gateSeconds: seconds,
})

describe('the gate-time book', () => {
  it('fits gateSeconds on the changed count and reports the error it made', () => {
    const fit = GateFitRules.fit([
      [10, 110],
      [20, 210],
      [30, 310],
      [40, 410],
      [50, 510],
    ])
    assert.deepStrictEqual([fit.samples, fit.slope, fit.intercept, fit.error, fit.maxChanged], [5, 10, 10, 0, 50])
    // A slope never goes negative (more files cannot make a gate cheaper), an empty fit is all zeroes.
    assert.isTrue(
      GateFitRules.fit([
        [10, 900],
        [50, 100],
      ]).slope >= 0,
    )
    assert.deepStrictEqual(GateFitRules.fit([]), { intercept: 0, slope: 0, samples: 0, error: 0, maxChanged: 0 })
  })

  it('prices a line by its own record, by the fit inside its range, or by its own size past it', () => {
    const fit = GateFitRules.fit([
      [10, 110],
      [20, 210],
      [30, 310],
      [40, 410],
      [50, 510],
    ])
    // A slope of 10 s per file is a real size effect: the fit prices inside its range.
    assert.strictEqual(GateFitRules.price(fit, 30), 310)
    assert.strictEqual(GateFitRules.price(fit, 30, 640), 640)
    // Past the range it saw, before it has five samples, or with a flat fit: the line's own size (120 + 2 per file).
    assert.strictEqual(GateFitRules.price(fit, 300), 720)
    assert.strictEqual(GateFitRules.price(GateFitRules.nothing(), 300), 720)
    assert.strictEqual(GateFitRules.price(GateFitRules.nothing(), 20), 160)
    assert.strictEqual(
      GateFitRules.price(
        GateFitRules.fit([
          [10, 140],
          [20, 140],
          [30, 140],
          [40, 140],
          [50, 140],
        ]),
        30,
      ),
      180,
    )
  })

  it('reads the records it can use and skips the rest', () => {
    const text = [
      JSON.stringify({ at: '2026-12-14 10:00:00', lines: ['a'], sha: 'abc', gateSeconds: 217 }),
      JSON.stringify({ at: '2026-12-14 10:05:00', lines: ['b'], sha: '', gateSeconds: 90 }),
      JSON.stringify({ at: '2026-12-14 10:06:00', lines: [], sha: 'def', gateSeconds: 90 }),
      JSON.stringify({ at: '2026-12-14 10:07:00', lines: ['c'], sha: 'ghi' }),
      'not json',
      '',
    ].join('\n')
    assert.deepStrictEqual(GateFitRules.records(text), [record('abc', 217, 'a')])
  })

  it('joins each record to the lander the ledger says ran it, and splits the book per lander', () => {
    const rows = GateFitRules.hosts(
      [
        '7\t2026-12-14 10:00:00\tl-x\trunning\tbatch of 1 on m1-perso (lane 1) mode=selected',
        '8\t2026-12-14 10:10:00\tl-y\trunning\tbatch of 2 on cachyos-x8664-alex (lane 2) mode=selected',
        '9\t2026-12-14 10:09:00\tl-y\tpushed\t(git batch of 2) abc gate 1m',
      ].join('\n'),
    )
    const records = [
      record('s1', 120, 'l-x', '2026-12-14 10:01:00'),
      record('s2', 240, 'l-y', '2026-12-14 10:11:00'),
      record('s3', 300, 'l-z', '2026-12-14 10:12:00'),
    ]
    assert.deepStrictEqual(
      records.map(entry => GateFitRules.hostOf(rows, entry)),
      ['m1-perso', 'cachyos-x8664-alex', ''],
    )
    const changed = new Map([
      ['s1', 10],
      ['s2', 30],
      ['s3', 50],
    ])
    const fitted = GateFitRules.book({
      records,
      changedOf: sha => changed.get(sha) ?? 0,
      hostOf: entry => GateFitRules.hostOf(rows, entry),
      now: 1,
    })
    assert.deepStrictEqual([fitted.all.samples, fitted.all.maxChanged], [3, 50])
    assert.deepStrictEqual([...fitted.hosts.keys()].sort(), ['cachyos-x8664-alex', 'm1-perso'])
    assert.strictEqual(fitted.at, Math.floor(Date.parse('2026-12-14T10:12:00') / 1000))
  })

  it('prefers the lander’s own fit once it has five samples, else the whole book’s', () => {
    const all = GateFitRules.fit([
      [10, 100],
      [20, 200],
      [30, 300],
      [40, 400],
      [50, 500],
    ])
    const small = GateFitRules.fit([
      [10, 100],
      [20, 200],
    ])
    const fitted: GateFitBook = { at: 1, all, hosts: new Map([['m1-perso', small]]) }
    assert.strictEqual(GateFitRules.pick(fitted, Option.some('m1-perso')), all)
    assert.strictEqual(GateFitRules.pick(fitted, Option.some('nowhere')), all)
    const grown: GateFitBook = { ...fitted, hosts: new Map([['m1-perso', all]]) }
    assert.strictEqual(GateFitRules.pick(grown, Option.some('m1-perso')), all)
    assert.strictEqual(GateFitRules.pick(grown, Option.some('cachyos-x8664-alex')), all)
  })

  it.effect('writes and reads the book beside the ledger', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fleet-fit-' })
      const all = GateFitRules.fit([
        [10, 110],
        [20, 210],
      ])
      const written: GateFitBook = { at: 42, all, hosts: new Map([['m1-perso', all]]) }
      yield* GateFits.save(directory, written)
      const read = yield* GateFits.load(directory)
      assert.deepStrictEqual(Option.getOrThrow(read), written)
      const missing = yield* GateFits.load(path.join(directory, 'nowhere'))
      assert.isTrue(Option.isNone(missing))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
