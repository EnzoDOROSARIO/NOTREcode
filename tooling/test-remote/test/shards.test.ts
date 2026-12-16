import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import {
  hasSummaryLine,
  jobNeedsVitestSummary,
  mergeShardRuns,
  planShards,
  prefixLines,
  shardArgs,
  shardTimeoutMs,
  shardTimeoutSeconds,
  type ShardRun,
} from '../shards.ts'

const run = (input: {
  readonly workerId: string
  readonly index: number
  readonly total: number
  readonly exitCode?: number
  readonly timedOut?: boolean
  readonly stdout?: ReadonlyArray<string>
  readonly stderr?: ReadonlyArray<string>
  readonly reroutedFrom?: string
}): ShardRun => ({
  workerId: input.workerId,
  shard: { index: input.index, total: input.total },
  exitCode: input.exitCode ?? 0,
  timedOut: input.timedOut ?? false,
  seconds: 12.3,
  transcript: { stdout: input.stdout ?? [], stderr: input.stderr ?? [] },
  reroutedFrom: input.reroutedFrom,
})

describe('the split across workers', () => {
  it('plans one shard per slot by default, or --shards N many, or only the missing --only indexes', () => {
    const workers = [
      { workerId: 'worker-a', slots: 1 },
      { workerId: 'worker-b', slots: 1 },
      { workerId: 'worker-c', slots: 1 },
    ]
    assert.deepEqual(planShards({ workers }), [
      { index: 1, total: 3 },
      { index: 2, total: 3 },
      { index: 3, total: 3 },
    ])
    assert.deepEqual(
      planShards({
        workers: [
          { workerId: 'worker-a', slots: 2 },
          { workerId: 'worker-b', slots: 3 },
        ],
      }),
      [
        { index: 1, total: 5 },
        { index: 2, total: 5 },
        { index: 3, total: 5 },
        { index: 4, total: 5 },
        { index: 5, total: 5 },
      ],
    )
    assert.deepEqual(planShards({ workers, shards: 2 }), [
      { index: 1, total: 2 },
      { index: 2, total: 2 },
    ])
    assert.deepEqual(planShards({ workers, shards: 6, only: [5, 2, 5, 9] }), [
      { index: 2, total: 6 },
      { index: 5, total: 6 },
    ])
  })

  it('asks vitest for the shard and tolerates an empty chunk only when there is more than one worker', () => {
    assert.deepEqual(shardArgs({ index: 2, total: 3 }), ['--shard=2/3', '--passWithNoTests'])
    assert.deepEqual(shardArgs({ index: 1, total: 1 }), [])
  })
})

describe('when a job is finished', () => {
  it('asks Vitest for its summary only from a Vitest project, never from typecheck or preflight', () => {
    assert.isTrue(jobNeedsVitestSummary('unit'))
    assert.isTrue(jobNeedsVitestSummary('system'))
    assert.isTrue(jobNeedsVitestSummary('acceptance'))
    assert.isFalse(jobNeedsVitestSummary('typecheck'))
    assert.isFalse(jobNeedsVitestSummary('preflight'))
  })

  it('takes an empty selection that exits 0 as a finished shard, and a nonzero empty exit as not finished', () => {
    assert.isTrue(hasSummaryLine('\u001b[33mNo test files found, exiting with code 0\u001b[39m'))
    assert.isFalse(hasSummaryLine('No test files found, exiting with code 1'))
  })
})

describe('the merged report', () => {
  it('names every worker that ran, keeps each transcript and reports green only when all shards are', () => {
    const merged = mergeShardRuns({
      project: 'system',
      runs: [
        run({ workerId: 'worker-a', index: 1, total: 2, stdout: ['Test Files 9 passed'] }),
        run({ workerId: 'worker-b', index: 2, total: 2, stdout: ['Test Files 8 passed'], stderr: ['slow chunk'] }),
      ],
    })
    assert.equal(merged.exitCode, 0)
    assert.include(merged.lines.join('\n'), '[remote] system: 2 shards on worker-a, worker-b')
    assert.include(merged.lines.join('\n'), 'shard 1/2 on worker-a: exit 0 in 12.3s')
    assert.include(merged.lines.join('\n'), '  [stdout] Test Files 9 passed')
    assert.include(merged.lines.join('\n'), '  [stderr] slow chunk')
    assert.equal(merged.lines.at(-1), '[remote] 2/2 shards green')
  })

  it('keeps the failing exit code, shows the worker that did not connect and the shard that moved', () => {
    const merged = mergeShardRuns({
      project: 'acceptance',
      runs: [
        run({ workerId: 'worker-a', index: 1, total: 3, stdout: ['ok'] }),
        run({ workerId: 'worker-b', index: 2, total: 3, exitCode: 1, stdout: ['1 failed'], reroutedFrom: 'worker-c' }),
        run({ workerId: 'worker-b', index: 3, total: 3, exitCode: 7, timedOut: true }),
      ],
      unconnected: [{ workerId: 'worker-c', message: 'SSH ended before the worker joined (exit 255)' }],
    })
    const text = merged.lines.join('\n')
    assert.equal(merged.exitCode, 1)
    assert.include(text, '[remote] worker-c did not connect: SSH ended before the worker joined (exit 255); its work moved to the workers that did')
    assert.include(text, 'shard 2/3 on worker-b (moved from worker-c): exit 1 in 12.3s')
    assert.include(text, 'shard 3/3 on worker-b: timed out in 12.3s')
    assert.include(text, '[remote] 2 of 3 shards red: shard 2/3 on worker-b, shard 3/3 on worker-b')
  })

  it('fails the run when no shard reported a result, instead of counting zero of zero as green', () => {
    const merged = mergeShardRuns({ project: 'system', runs: [] })
    const text = merged.lines.join('\n')
    assert.notEqual(merged.exitCode, 0)
    assert.include(text, '[remote] system: no shard reported a result')
    assert.include(text, 'rerun')
    assert.notInclude(text, 'shards green')
  })

  it('fails the run when one shard is reported twice, because the answer it displaced is missing', () => {
    const merged = mergeShardRuns({
      project: 'system',
      runs: [run({ workerId: 'worker-a', index: 1, total: 2 }), run({ workerId: 'worker-b', index: 1, total: 2 })],
    })
    const text = merged.lines.join('\n')
    assert.notEqual(merged.exitCode, 0)
    assert.include(text, 'shard 1/2 answered 2 times: one result or failure per shard is what proves coverage')
    assert.notInclude(text, 'shards green')
  })

  it('fails the run when a planned shard has neither a result nor a failure', () => {
    const merged = mergeShardRuns({ project: 'system', runs: [run({ workerId: 'worker-a', index: 1, total: 2 })] })
    const text = merged.lines.join('\n')
    assert.notEqual(merged.exitCode, 0)
    assert.include(text, 'coverage: shard 2/2 has no result: no worker reported it')
    assert.notInclude(text, 'shards green')
  })

  it('fails the run when the rows disagree on how many shards the plan had', () => {
    const merged = mergeShardRuns({
      project: 'system',
      runs: [run({ workerId: 'worker-a', index: 1, total: 2 }), run({ workerId: 'worker-b', index: 2, total: 3 })],
    })
    const text = merged.lines.join('\n')
    assert.notEqual(merged.exitCode, 0)
    assert.include(text, 'coverage: shards disagree on the total: 1/2, 2/3')
    assert.notInclude(text, 'shards green')
  })

  it('stays green for a covered plan whose second shard moved to a worker that did answer', () => {
    const merged = mergeShardRuns({
      project: 'system',
      runs: [run({ workerId: 'worker-a', index: 1, total: 2 }), run({ workerId: 'worker-b', index: 2, total: 2, reroutedFrom: 'worker-c' })],
      unconnected: [{ workerId: 'worker-c', message: 'SSH ended before the worker joined (exit 255)' }],
    })
    assert.equal(merged.exitCode, 0)
    assert.equal(merged.lines.at(-1), '[remote] 2/2 shards green')
  })

  it('keeps a shard red when it timed out, whatever exit code the timeout left behind', () => {
    const merged = mergeShardRuns({ project: 'system', runs: [run({ workerId: 'worker-a', index: 1, total: 1, exitCode: 0, timedOut: true })] })
    assert.notEqual(merged.exitCode, 0)
    assert.equal(merged.lines.at(-1), '[remote] 1 of 1 shards red: shard 1/1 on worker-a')
  })

  it('stays green for one worker whose shard selected no test files, because an empty selection is not a missing run', () => {
    const merged = mergeShardRuns({
      project: 'system',
      runs: [run({ workerId: 'worker-a', index: 1, total: 1, stdout: ['No test files found, exiting with code 0'] })],
    })
    assert.equal(merged.exitCode, 0)
    assert.equal(merged.lines.at(-1), '[remote] 1/1 shards green')
  })

  it('ends with a verdict table in plan order, whatever order the rows arrived in, naming where a shard moved from', () => {
    const merged = mergeShardRuns({
      project: 'acceptance',
      runs: [run({ workerId: 'worker-b', index: 2, total: 2, reroutedFrom: 'worker-c' }), run({ workerId: 'worker-a', index: 1, total: 2 })],
      unconnected: [{ workerId: 'worker-c', message: 'gone' }],
    })
    assert.deepEqual(
      merged.lines.filter(line => line.startsWith('[remote] verdict') || line.startsWith('[remote]   ')),
      [
        '[remote] verdict for acceptance:',
        '[remote]   shard  worker    moved from  result',
        '[remote]   1/2    worker-a  -           green',
        '[remote]   2/2    worker-b  worker-c    green',
      ],
    )
  })

  it('carries every verdict into the table: a timeout, an exit code, an unplaced shard, a doubled one and a hole', () => {
    const merged = mergeShardRuns({
      project: 'system',
      runs: [
        run({ workerId: 'worker-a', index: 1, total: 5, timedOut: true }),
        run({ workerId: 'worker-b', index: 2, total: 5, exitCode: 7 }),
        run({ workerId: 'worker-d', index: 4, total: 5 }),
        run({ workerId: 'worker-e', index: 4, total: 5 }),
      ],
      failures: [{ shard: { index: 3, total: 5 }, workerId: 'worker-c', message: 'lost worker-c' }],
    })
    const cells = merged.lines
      .filter(line => /^\[remote] {3}/.test(line) && !line.includes('shard  worker'))
      .map(line =>
        line
          .replace('[remote]', '')
          .trim()
          .split(/\s{2,}/),
      )
    assert.deepEqual(cells, [
      ['1/5', 'worker-a', '-', 'timed out'],
      ['2/5', 'worker-b', '-', 'exit 7'],
      ['3/5', 'worker-c', '-', 'unplaced'],
      ['4/5', '-', '-', 'reported 2 times'],
      ['5/5', '-', '-', 'missing'],
    ])
  })

  it('fails the run for a shard no worker could take, even when every other shard is green', () => {
    const merged = mergeShardRuns({
      project: 'system',
      runs: [run({ workerId: 'worker-a', index: 1, total: 2 })],
      failures: [{ shard: { index: 2, total: 2 }, workerId: 'worker-b', message: 'lost worker-b' }],
    })
    const text = merged.lines.join('\n')
    assert.equal(merged.exitCode, 1)
    assert.include(text, '[remote] shard 2/2 unplaced on worker-b: lost worker-b')
    assert.include(text, '[remote] 1 of 2 shards red: shard 2/2 unplaced')
  })
})

describe('a shard wall clock', () => {
  it('gives the system and acceptance projects 90 minutes: browsers and served processes fit neither 30 nor 60', () => {
    assert.equal(shardTimeoutMs({ project: 'system' }), 90 * 60_000)
    assert.equal(shardTimeoutMs({ project: 'acceptance' }), 90 * 60_000)
    assert.equal(shardTimeoutMs({ project: 'unit' }), 30 * 60_000)
    assert.equal(shardTimeoutMs({ project: 'typecheck' }), 30 * 60_000)
  })

  it('lets one call override its wall, and ignores an empty, zero or junk override', () => {
    assert.equal(shardTimeoutMs({ project: 'unit', overrideSeconds: 45 }), 45_000)
    assert.equal(shardTimeoutMs({ project: 'system', overrideSeconds: 3600 }), 3_600_000)
    assert.isUndefined(shardTimeoutSeconds(''))
    assert.isUndefined(shardTimeoutSeconds(undefined))
    assert.isUndefined(shardTimeoutSeconds('0'))
    assert.isUndefined(shardTimeoutSeconds('soon'))
    assert.equal(shardTimeoutSeconds('120'), 120)
  })
})

describe('the per-worker stream prefix', () => {
  it('emits whole lines with the worker name and flushes the partial tail', () => {
    const written: Array<string> = []
    const writer = prefixLines({ prefix: '[worker-b] ', write: text => Effect.sync(() => void written.push(text)) })
    return Effect.gen(function* () {
      yield* writer.write('one\ntw')
      yield* writer.write('o\nthree')
      assert.deepEqual(written, ['[worker-b] one\n[worker-b] two\n'])
      yield* writer.flush()
      assert.deepEqual(written, ['[worker-b] one\n[worker-b] two\n', '[worker-b] three\n'])
    })
  })
})
