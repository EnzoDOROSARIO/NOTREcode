import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { comparePackages, consumerPackages } from '../consumer-packages.ts'

const uses = [
  { importer: 'plugins/queue', name: 'effect' },
  { importer: 'plugins/queue', name: '@acme/kernel' },
  { importer: 'plugins/queue', name: 'parser' },
  { importer: 'plugins/queue', name: 'preview' },
]

/** The queue imports effect (patched) and two packages of the root, one under an alias; effect brings `msgpack`. Only another plugin has `chart`. */
const lockfile = `---
lockfileVersion: '9.0'

importers:

  .:
    packageManagerDependencies:
      pnpm:
        specifier: 12.0.0
        version: 12.0.0

---
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

catalogs:
  default:
    effect:
      specifier: 4.2.1
      version: 4.2.1

patchedDependencies:
  effect@4.2.1: aaaa

importers:

  .:
    devDependencies:
      parser:
        specifier: 1.0.0
        version: 1.0.0
      preview:
        specifier: npm:preview-next@7.0.0
        version: preview-next@7.0.0

  plugins/chart:
    dependencies:
      chart:
        specifier: 2.0.0
        version: 2.0.0

  plugins/queue:
    dependencies:
      '@acme/kernel':
        specifier: workspace:*
        version: link:../../packages/kernel
      effect:
        specifier: 'catalog:'
        version: 4.2.1(patch_hash=aaaa)

packages:

  chart@2.0.0:
    resolution: {integrity: sha512-chart}

  effect@4.2.1:
    resolution: {integrity: sha512-effect}

  msgpack@3.0.0:
    resolution: {integrity: sha512-msgpack}

  parser@1.0.0:
    resolution: {integrity: sha512-parser}

  preview-next@7.0.0:
    resolution: {integrity: sha512-preview}

snapshots:

  chart@2.0.0: {}

  effect@4.2.1(patch_hash=aaaa):
    dependencies:
      msgpack: 3.0.0

  msgpack@3.0.0: {}

  parser@1.0.0: {}

  preview-next@7.0.0: {}
`

const compare = (to: string) => comparePackages({ from: lockfile, to, uses })
const edit = (...pairs: ReadonlyArray<readonly [string, string]>) =>
  pairs.reduce((text, [before, after]) => {
    assert.include(text, before)

    return text.replaceAll(before, after)
  }, lockfile)

describe('the packages the landing consumer runs with', () => {
  it('are the same when only a package of another plugin changed', () => {
    assert.strictEqual(compare(lockfile), 'same')
    assert.strictEqual(compare(edit(['chart@2.0.0', 'chart@2.1.0'], ['version: 2.0.0', 'version: 2.1.0'], ['sha512-chart', 'sha512-chart2'])), 'same')
    assert.strictEqual(
      compare(
        edit([
          '  plugins/queue:\n    dependencies:\n',
          '  plugins/queue:\n    dependencies:\n      chart:\n        specifier: 2.0.0\n        version: 2.0.0\n',
        ]),
      ),
      'same',
    )
  })

  for (const { name, to, answer } of [
    { name: 'a direct package has another version', to: edit(['parser@1.0.0', 'parser@1.0.1'], ['version: 1.0.0', 'version: 1.0.1']), answer: 'parser@1.0.0' },
    {
      name: 'a package of a package has another version',
      to: edit(['msgpack@3.0.0', 'msgpack@3.0.1'], ['msgpack: 3.0.0', 'msgpack: 3.0.1']),
      answer: 'effect@4.2.1(patch_hash=aaaa)',
    },
    { name: 'a patch changed', to: edit(['aaaa', 'bbbb']), answer: 'effect@4.2.1(patch_hash=aaaa)' },
    { name: 'the same version has other content', to: edit(['sha512-msgpack', 'sha512-other']), answer: 'msgpack@3.0.0' },
    { name: 'a setting changed', to: edit(['autoInstallPeers: true', 'autoInstallPeers: false']), answer: 'the settings of the lockfile changed' },
    { name: 'pnpm itself changed', to: edit(['12.0.0', '12.0.1']), answer: 'the settings of the lockfile changed' },
    {
      name: 'a package the queue imports is gone',
      to: edit(['      parser:\n        specifier: 1.0.0\n        version: 1.0.0\n', '']),
      answer: 'parser is not in the lockfile for plugins/queue',
    },
    { name: 'a package it brings is not described', to: edit(['  msgpack@3.0.0: {}\n', '']), answer: 'msgpack@3.0.0 is not in the lockfile' },
    { name: 'the lockfile has no packages', to: "lockfileVersion: '9.0'\n", answer: 'the lockfile has another shape' },
    { name: 'the lockfile is no YAML', to: 'importers: [', answer: 'the lockfile could not be read' },
  ])
    it(`differ, or cannot be told, when ${name}`, () => void assert.strictEqual(compare(to), answer))

  it('cannot be told when the queue seems to import none', () =>
    void assert.strictEqual(comparePackages({ from: lockfile, to: lockfile, uses: [] }), 'the queue names no installed package'))

  it.live(
    'are all found in the lockfile of this repository, those of the tooling the consumer spawns too',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* path.fromFileUrl(new URL('../../..', import.meta.url))
        const found = yield* consumerPackages(root)
        for (const use of [
          { importer: 'plugins/integration-queue', name: 'effect' },
          { importer: 'packages/kernel', name: 'effect' },
          { importer: 'tooling/tree-rules', name: 'oxc-parser' },
        ])
          assert.deepInclude(found, use)
        const text = yield* fs.readFileString(path.join(root, 'pnpm-lock.yaml'))
        assert.strictEqual(comparePackages({ from: text, to: text, uses: found }), 'same')
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})
