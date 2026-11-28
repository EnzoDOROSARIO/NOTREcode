import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { mergeShardRuns, planShards, prefixLines, shardArgs, type ShardRun } from '../shards.ts'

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
  it('gives every worker its own shard of the same count', () => {
    const shards = planShards([{ workerId: 'cachyos' }, { workerId: 'm1' }, { workerId: 'pi' }])
    assert.deepEqual(shards, [
      { workerId: 'cachyos', shard: { index: 1, total: 3 } },
      { workerId: 'm1', shard: { index: 2, total: 3 } },
      { workerId: 'pi', shard: { index: 3, total: 3 } },
    ])
  })

  it('asks vitest for the shard and tolerates an empty chunk only when there is more than one worker', () => {
    assert.deepEqual(shardArgs({ index: 2, total: 3 }), ['--shard=2/3', '--passWithNoTests'])
    assert.deepEqual(shardArgs({ index: 1, total: 1 }), [])
  })
})

describe('the merged report', () => {
  it('names every worker that ran, keeps each transcript and reports green only when all shards are', () => {
    const merged = mergeShardRuns({
      project: 'system',
      runs: [
        run({ workerId: 'cachyos', index: 1, total: 2, stdout: ['Test Files 9 passed'] }),
        run({ workerId: 'm1', index: 2, total: 2, stdout: ['Test Files 8 passed'], stderr: ['slow chunk'] }),
      ],
    })
    assert.equal(merged.exitCode, 0)
    assert.include(merged.lines.join('\n'), '[remote] system: 2 shards on cachyos, m1')
    assert.include(merged.lines.join('\n'), 'shard 1/2 on cachyos: exit 0 in 12.3s')
    assert.include(merged.lines.join('\n'), '  [stdout] Test Files 9 passed')
    assert.include(merged.lines.join('\n'), '  [stderr] slow chunk')
    assert.equal(merged.lines.at(-1), '[remote] 2/2 shards green')
  })

  it('keeps the failing exit code, shows the worker that did not connect and the shard that moved', () => {
    const merged = mergeShardRuns({
      project: 'acceptance',
      runs: [
        run({ workerId: 'cachyos', index: 1, total: 3, stdout: ['ok'] }),
        run({ workerId: 'm1', index: 2, total: 3, exitCode: 1, stdout: ['1 failed'], reroutedFrom: 'pi' }),
        run({ workerId: 'm1', index: 3, total: 3, exitCode: 7, timedOut: true }),
      ],
      unconnected: [{ workerId: 'pi', message: 'SSH ended before the worker joined (exit 255)' }],
    })
    const text = merged.lines.join('\n')
    assert.equal(merged.exitCode, 1)
    assert.include(text, '[remote] pi did not connect: SSH ended before the worker joined (exit 255); its work moved to the workers that did')
    assert.include(text, 'shard 2/3 on m1 (moved from pi): exit 1 in 12.3s')
    assert.include(text, 'shard 3/3 on m1: timed out in 12.3s')
    assert.include(text, '[remote] 2 of 3 shards red: shard 2/3 on m1, shard 3/3 on m1')
  })

  it('fails the run for a shard no worker could take, even when every other shard is green', () => {
    const merged = mergeShardRuns({
      project: 'system',
      runs: [run({ workerId: 'cachyos', index: 1, total: 2 })],
      failures: [{ shard: { index: 2, total: 2 }, workerId: 'm1', message: 'lost m1' }],
    })
    const text = merged.lines.join('\n')
    assert.equal(merged.exitCode, 1)
    assert.include(text, '[remote] shard 2/2 unplaced on m1: lost m1')
    assert.include(text, '[remote] 1 of 2 shards red: shard 2/2 unplaced')
  })
})

describe('the per-worker stream prefix', () => {
  it('emits whole lines with the worker name and flushes the partial tail', () => {
    const written: Array<string> = []
    const writer = prefixLines({ prefix: '[m1] ', write: text => Effect.sync(() => void written.push(text)) })
    return Effect.gen(function* () {
      yield* writer.write('one\ntw')
      yield* writer.write('o\nthree')
      assert.deepEqual(written, ['[m1] one\n[m1] two\n'])
      yield* writer.flush()
      assert.deepEqual(written, ['[m1] one\n[m1] two\n', '[m1] three\n'])
    })
  })
})
