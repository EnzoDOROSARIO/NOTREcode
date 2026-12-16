import { assert, describe, it } from '@effect/vitest'
import { FullRunGuard } from '../full-run-guard.ts'

/** Owner 2026-12-16: a local run of every system test pinned the host for hours; it is refused outside CI. */
const argv = (...args: ReadonlyArray<string>) => ['node', 'vitest.mjs', 'run', ...args]

describe('the full system run guard', () => {
  it('refuses every system test, or every project, outside CI', () => {
    assert.isString(FullRunGuard.refusalOf({ argv: argv('--project', 'system'), ci: false }))
    assert.isString(FullRunGuard.refusalOf({ argv: argv('--project=unit', '--project=system'), ci: false }))
    assert.isString(FullRunGuard.refusalOf({ argv: argv(), ci: false }))
    assert.isString(FullRunGuard.refusalOf({ argv: argv('--project', 'system', '--reporter', 'dot'), ci: false }))
  })

  it('treats everything after `--` as passthrough, not a filter or flag (pnpm 12 forwards the `--`)', () => {
    assert.isString(FullRunGuard.refusalOf({ argv: argv('--project', 'system', '--', 'plugins/a/test/b.system.test.ts'), ci: false }))
    assert.isString(FullRunGuard.refusalOf({ argv: argv('--project', 'system', '--', '--shard=1/3'), ci: false }))
    assert.isUndefined(FullRunGuard.refusalOf({ argv: argv('--project', 'system', 'plugins/a/test/b.system.test.ts', '--', '--reporter', 'dot'), ci: false }))
  })

  it('lets named files, a shard, the unit project and CI run', () => {
    assert.isUndefined(FullRunGuard.refusalOf({ argv: argv('--project', 'system', 'plugins/a/test/b.system.test.ts'), ci: false }))
    assert.isUndefined(FullRunGuard.refusalOf({ argv: argv('--project', 'system', '--shard=1/3'), ci: false }))
    assert.isUndefined(FullRunGuard.refusalOf({ argv: argv('--project', 'unit'), ci: false }))
    assert.isUndefined(FullRunGuard.refusalOf({ argv: argv('--project', 'system'), ci: true }))
  })
})
