import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import {
  CatalogProjection,
  CatalogProjection as CatalogProjectionSchema,
  type FeatureInput,
  MediaReferences,
  Projection,
  type ProjectionInput,
  ProjectionProblems,
  UnsafePath,
} from '../src/catalog-projection.ts'
import { Catalog, type CatalogData, CatalogInvalid, type CatalogEntry } from '../src/catalog.ts'

/**
 * A fresh generation of the manifests the docs site is built from: `node docs/src/main.ts manifests --out-dir <tmp>` runs
 * the registry, the catalog checks and the page generation, and writes the manifests (never the Astro site, which
 * docs/test/build-deterministic.system.test.ts and site.system.test.ts build). A temporary directory keeps two test files
 * and two runs from sharing a tree, and proves the manifest this checkout writes, not one an earlier commit left in the
 * gitignored `docs/site/src/generated/`.
 */
const runManifests = (repo: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const out = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-docs-manifests-' })
      const handle = yield* spawner.spawn(
        ChildProcess.make(host.execPath, [path.join(repo, 'docs/src/main.ts'), 'manifests', '--out-dir', out], {
          cwd: repo,
          stdin: 'ignore',
          env: { ASTRO_TELEMETRY_DISABLED: '1' },
          extendEnv: true,
        }),
      )
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })
      const code = yield* handle.exitCode
      if (code !== 0) return yield* Effect.die(new Error(`node docs/src/main.ts manifests exited ${code}:\n${`${stdout}\n${stderr}`.slice(-2000)}`))
      const built = path.join(out, 'src', 'generated')
      const manifests = {
        projection: yield* fs.readFileString(path.join(built, 'catalog-projection.json')),
        catalog: yield* fs.readFileString(path.join(built, 'catalog.json')),
      }
      // Mode `manifests` writes the three manifests and nothing else: no `dist`, no media tree. The site is built and served
      // by docs/test/build-deterministic.system.test.ts and docs/test/site.system.test.ts, never by the unit project.
      for (const entry of ['dist', 'public']) assert.isFalse(yield* fs.exists(path.join(out, entry)), `manifests mode writes no ${entry}/`)
      return manifests
    }),
  )

/** The first fresh generation of this file, so the completeness case and the determinism case pay for one run between them. */
let firstRun: { readonly projection: string; readonly catalog: string } | undefined
const freshManifests = (repo: string) => (firstRun === undefined ? Effect.map(runManifests(repo), value => (firstRun = value)) : Effect.succeed(firstRun))

const setting = (key: string) => ({
  key,
  path: ['plugins', 'builtin', 'backlog', 'config', key.slice('backlog.'.length)],
  description: `${key} does it.`,
  scopes: ['installation'],
  apply: 'live',
  secret: false,
  default: null,
  env: null,
  control: { _tag: 'Json' as const },
})

const catalog: CatalogData = {
  plugins: [
    {
      id: 'backlog',
      description: 'Board.',
      version: '0.1.0',
      enabledByDefault: false,
      permissions: ['net', 'fs'],
      operations: [{ id: 'backlog.list', kind: 'query', description: 'Items.', destructive: false, readOnly: true, commands: ['mao backlog list'] }],
      settings: [setting('backlog.enabled'), setting('backlog.reviewMode')],
    },
    {
      id: 'goals',
      description: 'Goals.',
      version: null,
      enabledByDefault: true,
      permissions: [],
      operations: [],
      settings: [],
    },
  ],
  presets: [],
}

const page = (id: string, text: string) => {
  const entry = Catalog.parseEntry({ id, text })
  return entry instanceof CatalogInvalid ? entry : entry
}

const pages: ReadonlyArray<CatalogEntry> = [
  page(
    'backlog',
    '---\nreadme: plugins/backlog/README.md\nscreenshots: shots/backlog-phone-01-board.png, shots/backlog-desktop-01-board.png\nrecordings: apps/cli/artifacts/backlog-list.txt\n---\n\nA kanban board.\n\n## Use cases\n\n1. **Claim it**: an agent claims an item.\n2. **Sync**: issues mirror both ways.\n\n## Key settings\n\n1. `backlog.reviewMode`: gated.\n',
  ),
  page('goals', '---\nreadme: plugins/goals/README.md\n---\n\nLong-running goals.\n\n## Use cases\n\n1. **Overnight**: it runs.\n'),
].flatMap(entry => (entry instanceof CatalogInvalid ? [] : [entry]))

const features = (id: string, list: ReadonlyArray<FeatureInput>) => new Map([[id, list]])

const board: FeatureInput = {
  id: 'board',
  title: 'The board',
  summary: 'A kanban board.',
  surfaces: ['web', 'cli'],
  operations: ['backlog.list'],
  settings: ['backlog.reviewMode'],
  proof: [
    { kind: 'scene', file: 'apps/web/test/backlog.scene.test.ts', test: 'shows the columns' },
    { kind: 'cli', recording: 'apps/cli/artifacts/backlog-list.txt' },
    { kind: 'screenshot', desktop: 'apps/web/artifacts/backlog-desktop-01-board.png', phone: 'apps/web/artifacts/backlog-phone-01-board.png' },
  ],
}

const files = new Map<string, number>([
  ['plugins/backlog/README.md', 10],
  ['plugins/goals/README.md', 11],
  ['shots/backlog-phone-01-board.png', 20],
  ['shots/backlog-desktop-01-board.png', 21],
  ['apps/cli/artifacts/backlog-list.txt', 30],
  ['apps/web/artifacts/backlog-desktop-01-board.png', 40],
  ['apps/web/artifacts/backlog-phone-01-board.png', 41],
  ['apps/web/test/backlog.scene.test.ts', 50],
])

const input = (overrides: Partial<ProjectionInput> = {}): ProjectionInput => ({
  catalog,
  entries: pages,
  registry: new Set(['backlog', 'goals']),
  features: features('backlog', [board]),
  exists: file => files.has(file),
  size: file => files.get(file) ?? 0,
  ...overrides,
})

describe('catalog projection', () => {
  it.effect('refuses a path that escapes the repository or names something else', () =>
    Effect.sync(() => {
      assert.isUndefined(UnsafePath.problem('apps/web/artifacts/a.png'))
      for (const unsafe of [
        '../secrets.png',
        'apps/../../etc/passwd',
        '/etc/passwd',
        'https://example.com/a.png',
        'apps\\web\\a.png',
        'apps//a.png',
        'a\u0000b',
        '~/a.png',
      ])
        assert.isString(UnsafePath.problem(unsafe), `${unsafe} must be refused`)
    }),
  )

  it('merges the registry, the page prose and the optional feature declarations into one entry per built-in', () => {
    const projection = Projection.of(input())
    assert.strictEqual(projection.version, 1)
    assert.deepStrictEqual(
      projection.entries.map(entry => entry.id),
      ['backlog', 'goals'],
    )
    const backlog = projection.entries[0]
    if (backlog === undefined) return assert.fail('backlog entry')
    assert.strictEqual(backlog.pitch, 'A kanban board.')
    assert.deepStrictEqual(backlog.useCases, ['**Claim it**: an agent claims an item.', '**Sync**: issues mirror both ways.'])
    assert.deepStrictEqual(backlog.keySettings, [{ key: 'backlog.reviewMode', text: 'gated.' }])
    assert.strictEqual(backlog.featuresSource, 'declared')
    assert.deepStrictEqual(
      backlog.features.map(feature => feature.id),
      ['board'],
    )
    assert.deepStrictEqual(backlog.missing, [])
    const goals = projection.entries[1]
    if (goals === undefined) return assert.fail('goals entry')
    assert.strictEqual(goals.featuresSource, 'page-only')
    assert.deepStrictEqual(goals.missing, ['features-json', 'features', 'version', 'operations', 'settings', 'evidence'])
  })

  it('pairs a screenshot with its phone sibling across both sources, and keeps a phone capture alone rather than dropping it', () => {
    const projection = Projection.of(input())
    const backlog = projection.entries[0]
    if (backlog === undefined) return assert.fail('backlog entry')
    assert.deepStrictEqual(backlog.screenshots, [
      { desktop: 'apps/web/artifacts/backlog-desktop-01-board.png', phone: 'apps/web/artifacts/backlog-phone-01-board.png', namedBy: ['features-json'] },
      { desktop: 'shots/backlog-desktop-01-board.png', phone: 'shots/backlog-phone-01-board.png', namedBy: ['catalog-page'] },
    ])
    assert.deepStrictEqual(backlog.recordings, [{ file: 'apps/cli/artifacts/backlog-list.txt', ansi: false, json: false }])
    const orphan = Catalog.parseEntry({
      id: 'backlog',
      text: '---\nreadme: plugins/backlog/README.md\nscreenshots: shots/backlog-phone-02-only.png\n---\n\nBoard.\n\n## Use cases\n',
    })
    if (orphan instanceof CatalogInvalid) return assert.fail(orphan.message)
    const projected = Projection.of(input({ entries: [orphan], features: new Map() }))
    assert.deepStrictEqual(projected.entries[0]?.screenshots, [{ desktop: 'shots/backlog-phone-02-only.png', phone: null, namedBy: ['catalog-page'] }])
  })

  it('a feature with no proof beyond a debt entry is marked as missing evidence, and keeps the debt reference', () => {
    const debt: FeatureInput = { ...board, id: 'unproven', proof: [{ kind: 'debt', id: 'backlog-unproven' }] }
    const projection = Projection.of(input({ features: features('backlog', [debt]) }))
    const feature = projection.entries[0]?.features[0]
    if (feature === undefined) return assert.fail('feature')
    assert.deepStrictEqual(feature.missing, ['evidence'])
    assert.deepStrictEqual(feature.proof, [{ kind: 'debt', file: null, test: null, debt: 'backlog-unproven', recording: null }])
    assert.deepStrictEqual(feature.requirements.permissions, ['fs', 'net'])
  })

  it('is deterministic: the same input writes the same bytes, whatever order the sources are in', () => {
    const first = Projection.of(input())
    const reordered = Projection.of({
      ...input(),
      catalog: { ...catalog, plugins: [...catalog.plugins].reverse() },
      features: new Map([...features('backlog', [board])].reverse()),
    })
    assert.strictEqual(JSON.stringify(reordered, null, 2), JSON.stringify(first, null, 2))
    assert.match(`${JSON.stringify(first, null, 2)}\n`, /"version": 1/u)
  })

  it('refuses an unknown id, a missing file, an unsafe path and a feature citing something its plugin does not have', () => {
    const ghost = page('ghost', '---\nreadme: plugins/goals/README.md\n---\n\nGhost.\n\n## Use cases\n')
    if (ghost instanceof CatalogInvalid) return assert.fail(ghost.message)
    const stray = { ...board, id: 'stray', operations: ['backlog.nope'], settings: ['backlog.nope'] }
    const problems = ProjectionProblems.all(
      input({
        entries: [...pages, ghost],
        features: new Map([
          ['backlog', [stray, { ...board, id: 'stray' }]],
          ['unknown', [board]],
        ]),
      }),
    )
    assert.deepStrictEqual(
      problems.map(finding => `${finding.kind}: ${finding.message}`),
      [
        'broken: docs/catalog/ghost.md describes no built-in: rename it to a built-in id or delete it',
        'citation: plugins/backlog/features.json: feature stray names backlog.nope, which backlog does not expose itself',
        'citation: plugins/backlog/features.json: feature stray names backlog.nope, which is not a backlog setting',
        'broken: plugins/backlog/features.json: feature stray is declared twice: feature ids are unique per plugin',
      ],
    )
    const unsafe = ProjectionProblems.all(input({ features: features('backlog', [{ ...board, proof: [{ kind: 'unit', file: '../x.ts', test: 't' }] }]) }))
    assert.deepStrictEqual(
      unsafe.map(finding => `${finding.kind}: ${finding.message}`),
      ['broken: plugins/backlog/features.json: feature board: ../x.ts contains an empty, "." or ".." segment'],
    )
    const absent = ProjectionProblems.all(input({ exists: file => file !== 'apps/cli/artifacts/backlog-list.txt' }))
    assert.deepStrictEqual(
      absent.map(finding => `${finding.kind}: ${finding.message}`),
      [
        'broken: plugins/backlog/features.json: feature board names apps/cli/artifacts/backlog-list.txt, which does not exist',
        'broken: catalog-page and features-json names apps/cli/artifacts/backlog-list.txt, which does not exist',
      ],
    )
  })

  it('the public shape decodes exactly: a consumer reads it without docs types, and extra keys are refused', () =>
    Effect.gen(function* () {
      const projection = Projection.of(input())
      const decoded = yield* Schema.decodeUnknownEffect(CatalogProjectionSchema)(projection, { onExcessProperty: 'error' })
      assert.deepStrictEqual(decoded, projection)
      const withExcess = { ...projection, leaked: 'secret' }
      const failure = yield* Effect.flip(Schema.decodeUnknownEffect(CatalogProjectionSchema)(withExcess))
      assert.match(String(failure), /leaked/u)
    }))

  it('lists each media path once with the byte size the generator measured, and names who asked for it', () => {
    const projection: CatalogProjection = Projection.of(input())
    assert.deepStrictEqual(
      MediaReferences.all(input()).map(reference => reference.file),
      [
        'apps/cli/artifacts/backlog-list.txt',
        'apps/web/artifacts/backlog-desktop-01-board.png',
        'apps/web/artifacts/backlog-phone-01-board.png',
        'shots/backlog-desktop-01-board.png',
        'shots/backlog-phone-01-board.png',
      ],
    )
    assert.deepStrictEqual(projection.media[0], {
      path: 'apps/cli/artifacts/backlog-list.txt',
      kind: 'recording',
      bytes: 30,
      namedBy: ['catalog-page', 'features-json'],
    })
    const absent = Projection.of(input({ exists: file => file !== 'shots/backlog-phone-01-board.png' }))
    assert.isFalse(
      absent.media.some(media => media.path === 'shots/backlog-phone-01-board.png'),
      'an absent artifact is never copied',
    )
    assert.deepStrictEqual(
      ProjectionProblems.all(input({ exists: file => file !== 'shots/backlog-phone-01-board.png' })).map(finding => finding.message),
      ['catalog-page names shots/backlog-phone-01-board.png, which does not exist'],
    )
  })

  it.live(
    'the real docs catalog is complete: every entry has its page, use cases, a projectable manifest and present artifacts',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repo = path.resolve(import.meta.dirname, '..', '..')
        const generated = yield* freshManifests(repo)
        const projection = yield* Schema.decodeUnknownEffect(CatalogProjectionSchema)(JSON.parse(generated.projection))
        // SAFETY: the generator writes catalog.json from Catalog.data, so it holds exactly CatalogData.
        const catalog = JSON.parse(generated.catalog) as CatalogData
        // A generated manifest older than the shape it decodes with is a stale export: rebuild it, never hand-edit it.
        assert.strictEqual(projection.version, 1, 'run node docs/src/main.ts build after appending catalog-projection.json')
        assert.strictEqual(projection.entries.length, catalog.plugins.length, 'one projection entry per built-in')
        assert.isAbove(catalog.plugins.length, 50, 'the registry lists the built-ins')
        for (const entry of catalog.plugins) {
          const projected = projection.entries.find(candidate => candidate.id === entry.id)
          assert.isDefined(projected, `${entry.id} is projected`)
          if (projected === undefined) continue
          assert.isString(projected.pitch, `${entry.id} has a pitch`)
          assert.isNotEmpty(projected.useCases, `${entry.id} has use cases`)
          assert.isString(projected.readme, `${entry.id} names its README`)
          assert.isFalse(projected.missing.includes('description'), `${entry.id} is described`)
        }
        for (const media of projection.media) {
          assert.isTrue(yield* fs.exists(path.join(repo, media.path)), `${media.path} exists`)
          assert.isAbove(media.bytes, 0)
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )

  // Two generator runs, neither of them an Astro build: the registry boots and the pages generate, `dist` never moves.
  // The first run is the completeness case's (shared, so a file costs two runs, not three); the second is fresh.
  it.live(
    'the generator writes the manifest deterministically: two fresh runs of the same checkout write the same bytes',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const path = yield* Path.Path
          const repo = path.resolve(import.meta.dirname, '..', '..')
          const before = yield* freshManifests(repo)
          const after = yield* runManifests(repo)
          assert.match(before.projection, /^\{\n {2}"version": 1,/u)
          assert.strictEqual(after.projection, before.projection)
          assert.strictEqual(after.catalog, before.catalog)
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )
})
