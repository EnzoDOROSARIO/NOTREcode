import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { AllowedCrossing, PluginImports, type PluginPackage } from '../imports.ts'
import { PluginWorkspace } from '../workspace.ts'

const plugin = (directory: string, name: string, specifiers: ReadonlyArray<string>): PluginPackage => ({
  directory,
  name,
  specifiers: new Set(specifiers),
})

const plugins = [
  plugin('plugins/accounts', '@notrecode/accounts', ['@notrecode/accounts', '@notrecode/accounts/contracts']),
  plugin('plugins/keep-awake', '@notrecode/keep-awake', ['@notrecode/keep-awake']),
]

/** The reviewed crossings `allow.json` keeps: a file, the specifier it writes, and why it stays. */
const AllowFile = Schema.fromJsonString(Schema.Array(AllowedCrossing))

describe('plugin boundaries', () => {
  it('reads a static import, a type import, a re-export and a dynamic import, and nothing else', () => {
    const text = [
      "import { a } from '@notrecode/keep-awake'",
      "import type { B } from '@notrecode/keep-awake/src/hidden.ts'",
      "export { c } from '@notrecode/keep-awake/contracts'",
      "const d = await import('@notrecode/keep-awake/src/dynamic.ts')",
      "// import { e } from '@notrecode/keep-awake/src/commented.ts'",
      "const f = '@notrecode/keep-awake/src/string.ts'",
    ].join('\n')
    assert.deepStrictEqual(
      PluginImports.of({ path: 'plugins/accounts/src/plugin.ts', text }).map(found => `${found.line}:${found.specifier}`),
      ['1:@notrecode/keep-awake', '2:@notrecode/keep-awake/src/hidden.ts', '3:@notrecode/keep-awake/contracts', '4:@notrecode/keep-awake/src/dynamic.ts'],
    )
  })

  it('keeps a published specifier, and reports an unpublished subpath and a relative path into another plugin', () => {
    const crossings = PluginImports.cross({
      plugins,
      files: [
        {
          path: 'plugins/accounts/src/plugin.ts',
          text: [
            "import { contract } from '@notrecode/keep-awake'",
            "import { internals } from '@notrecode/keep-awake/src/inhibitor.ts'",
            "import { neighbour } from '../../keep-awake/src/counter.ts'",
            "import { own } from './store.ts'",
            "import { shared } from '@notrecode/kernel'",
          ].join('\n'),
        },
      ],
    })
    assert.deepStrictEqual(crossings.map(PluginImports.describe), [
      'plugins/accounts/src/plugin.ts:2 imports @notrecode/keep-awake/src/inhibitor.ts (that subpath is not in the package exports)',
      "plugins/accounts/src/plugin.ts:3 imports ../../keep-awake/src/counter.ts (a relative path into another plugin's files)",
    ])
    const allow: ReadonlyArray<AllowedCrossing> = [
      { from: 'plugins/accounts/src/plugin.ts', specifier: '@notrecode/keep-awake/src/inhibitor.ts', reason: 'fixture' },
    ]
    assert.isTrue(PluginImports.allowed(crossings[0]!, allow), 'the exact pair is what an entry matches')
    assert.isFalse(PluginImports.allowed(crossings[1]!, allow), 'a specifier an entry does not name stays a crossing')
  })

  it('reports an import of another plugin outside its contract subpaths and the extension subpaths it declares', () => {
    const crossings = PluginImports.nonContract({
      plugins: [
        plugin('plugins/runs', '@notrecode/runs', ['@notrecode/runs', '@notrecode/runs/contracts', '@notrecode/runs/authoring', '@notrecode/runs/render']),
        ...plugins,
      ],
      extensions: new Map([['@notrecode/runs', new Set(['authoring'])]]),
      files: [
        {
          path: 'plugins/accounts/src/plugin.ts',
          text: [
            "import { runsList } from '@notrecode/runs/contracts'",
            "import { author } from '@notrecode/runs/authoring'",
            "import type { Run } from '@notrecode/runs'",
            "const render = () => import('@notrecode/runs/render')",
            "import { own } from '@notrecode/accounts/store'",
          ].join('\n'),
        },
      ],
    })
    assert.deepStrictEqual(crossings.map(PluginImports.describe), [
      'plugins/accounts/src/plugin.ts:3 imports @notrecode/runs (not a contract subpath nor one the plugin lists in notrecode.extends)',
      'plugins/accounts/src/plugin.ts:4 imports @notrecode/runs/render (not a contract subpath nor one the plugin lists in notrecode.extends)',
    ])
  })

  // reason: reads and parses every plugin source (about 900 files), which a loaded machine slows further: 49 s at load 49
  // on build-box during a landing gate (2026-12-08), where the old 30 s cap refused a line that was green.
  it.effect(
    'the workspace has no new import of another plugin’s internals',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(yield* path.fromFileUrl(new URL('../../../', import.meta.url)))
        const allow = yield* fs
          .readFileString(path.join(root, 'tooling/plugin-boundaries/allow.json'))
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(AllowFile)))
        const [files, packages] = yield* Effect.all([PluginWorkspace.sources(root), PluginWorkspace.packages(root)], {
          concurrency: 'inherit',
        })
        // A scan that read nothing would pass whichever way the plugins import each other: say what it covered.
        assert.isAbove(packages.length, 40, 'the workspace lists its plugin packages')
        assert.isAbove(files.length, 500, 'the scan reads every plugin source but its tests')
        const crossings = PluginImports.cross({ files, plugins: packages })
        assert.deepStrictEqual(
          crossings.filter(crossing => !PluginImports.allowed(crossing, allow)).map(PluginImports.describe),
          [],
          'import another plugin through the specifiers its package exports',
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )
})
