import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { FeatureMap } from '../src/scratch/feature-map.ts'

const map = `# Feature map

## Map

| Feature | Defined in | Operations | CLI | Evidence |
| ------- | ---------- | ---------- | --- | -------- |
| threads | \`plugins/threads\` | \`threads.create\` \`threads.list\` | \`mao threads new\` | \`apps/cli/artifacts/threads-*\` |
| usage | \`plugins/observability\` | \`usage.report\` | \`mao usage\` | none |

## After
| not | a | row | of | the map |
`

describe('feature map', () => {
  it('parses the rows under ## Map only, with every backticked id', () => {
    const parsed = FeatureMap.parse(map)
    expect(parsed.findings).toEqual([])
    expect(parsed.rows.map(row => [row.feature, row.operations])).toEqual([
      ['threads', ['threads.create', 'threads.list']],
      ['usage', ['usage.report']],
    ])
  })

  it('agrees with a registry that lists exactly its operations', () => {
    const rows = FeatureMap.parse(map).rows
    expect(FeatureMap.compare({ rows, operations: ['threads.create', 'threads.list', 'usage.report'] })).toEqual([])
  })

  it('fails on an operation added to the registry but not to the map, naming the row to edit', () => {
    const rows = FeatureMap.parse(map).rows
    const findings = FeatureMap.compare({ rows, operations: ['threads.create', 'threads.list', 'threads.pin', 'usage.report', 'lanterns.light'] })
    expect(findings.map(finding => [finding.kind, finding.message])).toEqual([
      ['unmapped', '`lanterns.light` is registered but the feature map does not list it'],
      ['unmapped', '`threads.pin` is registered but the feature map does not list it'],
    ])
    expect(findings[0]?.fix).toContain('Add a `lanterns` row')
    expect(findings[1]?.fix).toContain('Add it to the `threads` row (line 7)')
  })

  it('groups the unmapped operations of one namespace into one finding', () => {
    const rows = FeatureMap.parse(map).rows
    const findings = FeatureMap.compare({ rows, operations: ['threads.create', 'threads.list', 'usage.report', 'goals.create', 'goals.list'] })
    expect(findings.map(finding => finding.message)).toEqual(['`goals.create` `goals.list` are registered but the feature map does not list them'])
  })

  it('fails on a removed operation and on an id listed twice', () => {
    const twice = map.replace('`usage.report` |', '`usage.report` `threads.list` |')
    const findings = FeatureMap.compare({ rows: FeatureMap.parse(twice).rows, operations: ['threads.list', 'usage.report'] })
    expect(findings.map(finding => finding.kind).sort()).toEqual(['duplicate', 'stale'])
  })

  it.effect('resolves files, directories and prefix globs; reports what does not resolve', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const repoRoot = path.resolve(import.meta.dirname, '..', '..')
      const broken = map.replace('`apps/cli/artifacts/threads-*`', '`apps/cli/artifacts/threads-*` `apps/cli/artifacts/no-such-prefix-*` `verification/test/`')
      const findings = yield* FeatureMap.evidence({ rows: FeatureMap.parse(broken).rows, repoRoot })
      expect(findings.map(finding => finding.message)).toEqual(['`apps/cli/artifacts/no-such-prefix-*` (row threads, line 7) does not resolve to a file'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('the committed map parses, lists no id twice, and every path in it resolves', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repoRoot = path.resolve(import.meta.dirname, '..', '..')
      const parsed = FeatureMap.parse(yield* fs.readFileString(path.join(repoRoot, '.agents', 'skills', 'verify-maocode', 'references', 'feature-map.md')))
      expect(parsed.findings).toEqual([])
      const ids = parsed.rows.flatMap(row => row.operations)
      expect(new Set(ids).size).toBe(ids.length)
      expect(yield* FeatureMap.evidence({ rows: parsed.rows, repoRoot })).toEqual([])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
