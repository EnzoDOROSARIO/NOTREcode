import { assert, describe, it } from '@effect/vitest'
import { parseDurations, planShardCount } from '../plan.ts'

describe('sizing the baseline shards', () => {
  it('sizes by recorded durations when the files have them: about 15 minutes of wall per shard', () => {
    const files = Array.from({ length: 100 }, (_, index) => `apps/web/test/file-${String(index)}.system.test.ts`)
    const durations = Object.fromEntries(files.map(file => [file, 40]))
    // 4 000 recorded s over 2 workers per shard = 2 000 s of wall: two shards fit 900 s, the third holds the rest.
    assert.equal(planShardCount({ project: 'system', files, durations, targetSeconds: 900, workersPerShard: 2 }), 3)
  })

  it('falls back to the file count for files with no recorded duration, and never plans more shards than files', () => {
    const files = Array.from({ length: 100 }, (_, index) => `apps/web/test/file-${String(index)}.system.test.ts`)
    assert.equal(planShardCount({ project: 'system', files, targetSeconds: 900, workersPerShard: 2 }), 3)
    assert.equal(planShardCount({ project: 'system', files: files.slice(0, 2), targetSeconds: 900, workersPerShard: 2 }), 1)
    assert.equal(planShardCount({ project: 'system', files: [], targetSeconds: 900, workersPerShard: 2 }), 1)
  })

  it('reads recorded durations from both a vitest results.json and the plain path-table main-system keeps', () => {
    const results = JSON.stringify({ projects: { system: { files: { 'apps/web/test/a.system.test.ts': { duration: 60_000 } } } } })
    assert.deepEqual(parseDurations({ text: results, project: 'system' }), { 'apps/web/test/a.system.test.ts': 60 })
    assert.deepEqual(parseDurations({ text: 'apps/web/test/a.system.test.ts\t12000\napps/web/test/b.system.test.ts 3000\n', project: 'system' }), {
      'apps/web/test/a.system.test.ts': 12,
      'apps/web/test/b.system.test.ts': 3,
    })
    assert.deepEqual(parseDurations({ text: 'not a durations file', project: 'system' }), {})
  })
})
