import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { Features } from '../src/features/check.ts'
import { decodeFile, type Feature } from '../src/features/schema.ts'

/**
 * `features:check` over small fixture repositories: each one has the two files the check reads outside the plugin
 * folder (the feature map and VISION.md), one catalog page pointing at the package, and the files it names.
 */

const map = `# Feature map

## Map

| Feature | Defined in | Operations | CLI | Evidence |
| ------- | ---------- | ---------- | --- | -------- |
| backlog | \`plugins/backlog\` | \`backlog.list\` \`backlog.move\` | \`mao ops run backlog.list\` | \`plugins/backlog/test/\` |
`

const vision = `# Vision

## 1. Core platform

1. ✓ Every behavior is a typed operation.
2. ◐ A partly built line.
`

const testFile = `import { describe, it } from '@effect/vitest'

describe('backlog', () => {
  it('lists the items of a board', () => {})
  it('moves an item to done', () => {})
})
`

const feature = (overrides: Partial<Feature> = {}) => ({
  plugin: 'backlog',
  features: [
    {
      id: 'board',
      title: 'The board',
      summary: 'People and agents share one kanban board.',
      surfaces: ['web'],
      operations: ['backlog.list', 'backlog.move'],
      vision: ['1.1'],
      proof: [
        { kind: 'unit', file: 'plugins/backlog/test/backlog.test.ts', test: 'lists the items of a board' },
        { kind: 'screenshot', desktop: 'apps/web/artifacts/board-desktop.png', phone: 'apps/web/artifacts/board-phone.png' },
      ],
      ...overrides,
    },
  ],
})

/** A repository laid out for one check: catalog page, feature map, VISION.md, and the files a proof names. */
const repository = (options: { readonly features: string; readonly files?: Readonly<Record<string, string>>; readonly caps?: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'features-check-' })
    const files = {
      'docs/catalog/backlog.md': '---\nreadme: plugins/backlog/README.md\n---\n\nA board.\n',
      'plugins/backlog/README.md': '# backlog\n',
      'plugins/backlog/features.json': options.features,
      'plugins/backlog/test/backlog.test.ts': testFile,
      'apps/web/artifacts/board-desktop.png': 'png',
      'apps/web/artifacts/board-phone.png': 'png',
      '.agents/skills/verify-maocode/references/feature-map.md': map,
      'VISION.md': vision,
      ...options.files,
    } satisfies Record<string, string>
    for (const [file, content] of Object.entries(files)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
      yield* fs.writeFileString(path.join(root, file), content)
    }
    if (options.caps !== undefined) {
      yield* fs.makeDirectory(path.join(root, 'verification', 'features'), { recursive: true })
      yield* fs.writeFileString(path.join(root, 'verification', 'features', 'caps.json'), options.caps)
    }
    return root
  })

const kinds = (report: { readonly findings: ReadonlyArray<{ readonly kind: string }> }) => report.findings.map(finding => finding.kind)

describe('features:check', () => {
  it.effect('a valid file whose proofs all resolve has no findings', () =>
    Effect.gen(function* () {
      const root = yield* repository({ features: JSON.stringify(feature()) })
      const report = yield* Features.run({ repoRoot: root })
      expect(report.catalogs).toBe(1)
      expect(report.findings).toEqual([])
      expect(report.plugins.map(plugin => [plugin.plugin, plugin.features, plugin.missing, plugin.broken])).toEqual([['backlog', 1, 0, 0]])
      expect(Features.exitWorthy(report)).toBe(false)
      expect(Features.render(report)).toBe('backlog: 1 feature, 0 missing, 0 broken')
      // An unknown key is a broken file, never silently dropped: that is how a misspelt `proof` loses a whole list.
      const misspelt = yield* Effect.result(decodeFile(JSON.stringify({ ...feature(), proofs: [] })))
      expect(misspelt._tag).toBe('Failure')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('a test name the file does not contain, and a file that does not exist, are broken', () =>
    Effect.gen(function* () {
      const missingName = yield* repository({
        features: JSON.stringify(
          feature({
            proof: [
              { kind: 'unit', file: 'plugins/backlog/test/backlog.test.ts', test: 'deletes the whole board' },
              { kind: 'screenshot', desktop: 'apps/web/artifacts/board-desktop.png', phone: 'apps/web/artifacts/board-phone.png' },
            ],
          }),
        ),
      })
      const nameReport = yield* Features.run({ repoRoot: missingName })
      expect(kinds(nameReport)).toEqual(['broken'])
      expect(nameReport.findings[0]?.message).toContain('deletes the whole board is not in plugins/backlog/test/backlog.test.ts')
      expect(Features.exitWorthy(nameReport)).toBe(true)

      const missingFile = yield* repository({
        features: JSON.stringify(
          feature({
            proof: [
              { kind: 'unit', file: 'plugins/backlog/test/gone.test.ts', test: 'lists the items of a board' },
              { kind: 'screenshot', desktop: 'apps/web/artifacts/board-desktop.png', phone: 'apps/web/artifacts/board-phone.png' },
            ],
          }),
        ),
      })
      const fileReport = yield* Features.run({ repoRoot: missingFile })
      expect(kinds(fileReport)).toEqual(['broken'])
      expect(fileReport.findings[0]?.message).toContain('plugins/backlog/test/gone.test.ts does not exist')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('a web feature missing the phone half of its screenshot pair is missing; a named screenshot that is not on disk is broken', () =>
    Effect.gen(function* () {
      const half = yield* repository({
        features: JSON.stringify(
          feature({
            proof: [
              { kind: 'unit', file: 'plugins/backlog/test/backlog.test.ts', test: 'lists the items of a board' },
              { kind: 'screenshot', desktop: 'apps/web/artifacts/board-desktop.png' },
            ],
          }),
        ),
      })
      const report = yield* Features.run({ repoRoot: half })
      expect(report.findings.map(finding => [finding.kind, finding.message])).toEqual([['missing', 'a web surface needs a desktop and phone screenshot pair']])
      expect(report.plugins[0]?.missing).toBe(1)
      expect(report.plugins[0]?.broken).toBe(0)
      expect(Features.exitWorthy(report)).toBe(false)

      const absent = yield* repository({
        features: JSON.stringify(
          feature({
            proof: [
              { kind: 'unit', file: 'plugins/backlog/test/backlog.test.ts', test: 'lists the items of a board' },
              { kind: 'screenshot', desktop: 'apps/web/artifacts/board-desktop.png', phone: 'apps/web/artifacts/gone-phone.png' },
            ],
          }),
        ),
      })
      const absentReport = yield* Features.run({ repoRoot: absent })
      expect(absentReport.findings.map(finding => [finding.kind, finding.message])).toEqual([['broken', 'apps/web/artifacts/gone-phone.png does not exist']])
      expect(Features.exitWorthy(absentReport)).toBe(true)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('a debt proof is reported as debt and does not count as missing, even with a cap of 0', () =>
    Effect.gen(function* () {
      const root = yield* repository({
        features: JSON.stringify(feature({ proof: [{ kind: 'debt', id: 'W-12' }] })),
        caps: '{ "backlog": 0 }\n',
      })
      const report = yield* Features.run({ repoRoot: root })
      expect(kinds(report)).toEqual(['debt'])
      expect(report.plugins[0]?.missing).toBe(0)
      expect(report.plugins[0]?.debt).toBe(1)
      expect(report.overCaps).toEqual([])
      expect(Features.exitWorthy(report)).toBe(false)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('a plugin above its cap is exit-worthy, and at its cap it is not', () =>
    Effect.gen(function* () {
      const bare = JSON.stringify(feature({ proof: [], surfaces: ['agent'] }))
      const capped = yield* repository({ features: bare, caps: '{ "backlog": 0 }\n' })
      const over = yield* Features.run({ repoRoot: capped })
      expect(over.overCaps).toEqual([{ plugin: 'backlog', missing: 1, cap: 0 }])
      expect(Features.exitWorthy(over)).toBe(true)
      expect(Features.render(over)).toContain('✗ cap backlog: 1 missing > 0')

      const room = yield* repository({ features: bare, caps: '{ "backlog": 1 }\n' })
      const atCap = yield* Features.run({ repoRoot: room })
      expect(atCap.overCaps).toEqual([])
      expect(Features.exitWorthy(atCap)).toBe(false)
      expect(Features.render(atCap).split('\n')[0]).toBe('backlog: 1 feature, 1 missing, 0 broken, cap 1')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('a duplicate feature id is broken', () =>
    Effect.gen(function* () {
      const root = yield* repository({
        features: JSON.stringify({
          plugin: 'backlog',
          features: [feature().features[0], feature().features[0]],
        }),
      })
      const report = yield* Features.run({ repoRoot: root })
      expect(report.findings.filter(finding => finding.kind === 'broken').map(finding => finding.message)).toEqual([
        'board appears 2 times in plugins/backlog/features.json',
      ])
      expect(Features.exitWorthy(report)).toBe(true)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('an operation outside the feature map and a VISION.md line that does not exist are broken', () =>
    Effect.gen(function* () {
      const root = yield* repository({
        features: JSON.stringify(feature({ operations: ['backlog.list', 'backlog.teleport'], vision: ['1.1', '9.9'] })),
      })
      const report = yield* Features.run({ repoRoot: root })
      expect(report.findings.map(finding => [finding.kind, finding.message])).toEqual([
        ['broken', 'operation backlog.teleport is in no feature-map row'],
        ['broken', 'VISION.md line 9.9 does not exist'],
        ['uncovered', '1 operation(s) of the backlog feature-map row belong to no feature: backlog.move'],
      ])
      expect(report.findings[0]?.fix).toContain('feature-map.md')
      expect(Features.exitWorthy(report)).toBe(true)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
