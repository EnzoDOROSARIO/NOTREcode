import { assert, describe, it } from '@effect/vitest'
import { classifyDependencies, CliDependencies, dependencyRow, type DependencyVerdict } from '../dependencies.ts'

/** The manifest a fixture declares: one dependency per section, so both sides of the split are covered. */
const manifest = { dependencies: { a: '1', b: '1', c: '1', d: '1', e: '1', f: '1', g: '1' }, devDependencies: { h: '1', i: '1' } }

/** A source file of the fixture: its path decides whether it is `src/` or the dev side. */
const file = (path: string, text: string) => ({ path, text })

const verdictsOf = (options: { readonly src: ReadonlyArray<{ path: string; text: string }>; readonly other: ReadonlyArray<{ path: string; text: string }> }) =>
  Object.fromEntries(classifyDependencies({ manifest, ...options }).map(entry => [entry.name, entry.verdict]))

/** A platform builtin, spelled in two parts so the repo's node-import scan does not read the fixture as an import. */
const builtin = ['node', 'fs'].join(':')

describe('direct dependencies', () => {
  it('judges each declared package by the imports that name it, not by the section it sits in', () => {
    const verdicts = verdictsOf({
      src: [
        file('apps/x/src/a.ts', "import { a } from 'a'"),
        file('apps/x/src/b.ts', "import type { B } from 'b'"),
        file('apps/x/src/b2.ts', "import { type C } from 'c'\nexport type { D } from 'c'"),
        file('apps/x/src/e.ts', "import { E } from 'e/builtin'"),
        file('apps/x/src/g.ts', "const g = await import('g/sub')"),
      ],
      other: [file('apps/x/test/f.ts', "import { f } from 'f'"), file('apps/x/test/h.ts', "import { h } from 'h'")],
    })
    assert.deepStrictEqual(verdicts, {
      a: 'runtime',
      b: 'type-only',
      c: 'type-only',
      d: 'unused',
      e: 'built-in registry',
      f: 'test kit',
      g: 'runtime',
      h: 'test kit',
      i: 'unused',
    } satisfies Record<string, DependencyVerdict>)
  })

  it('keeps a bundle external nothing imports as runtime: the bundle imports it from the package’s node_modules', () => {
    const classes = classifyDependencies({
      manifest: { dependencies: { pty: '1', 'addon-darwin': '1', stale: '1' } },
      src: [],
      other: [],
      externals: ['pty', /^addon(?:-[a-z]+)?$/u],
    })
    assert.deepStrictEqual(
      classes.map(entry => [entry.name, entry.verdict]),
      [
        ['addon-darwin', 'runtime'],
        ['pty', 'runtime'],
        ['stale', 'unused'],
      ],
    )
    assert.deepStrictEqual(classes[1]?.evidence, ['tooling/build-externals.ts bundle external'])
  })

  it('reads a package’s subpaths as one package, and a relative or builtin specifier as none', () => {
    const classes = classifyDependencies({
      manifest: { dependencies: { effect: '1' } },
      src: [
        file(
          'apps/x/src/a.ts',
          ["import { Schema } from 'effect'", "import * as Sql from 'effect/sql'", "import './local.ts'", `import '${builtin}'`].join('\n'),
        ),
      ],
      other: [],
    })
    assert.deepStrictEqual(dependencyRow(classes[0]!), ['effect', 'dependencies', 'runtime', '2', '0', '0'])
    assert.deepStrictEqual(classes[0]?.evidence, ['apps/x/src/a.ts:1 effect', 'apps/x/src/a.ts:2 effect/sql'])
  })
})

/** One generated table of the release: what a build wrote, read for the packages it names. */
const table = (path: string, text: string) => ({ path, text })

describe('the CLI’s plugin dependencies', () => {
  it('reads the release’s own set from the core and the generated tables, once each, in package order', () => {
    assert.deepStrictEqual(
      CliDependencies.expected({
        core: ['@notrecode/config', '@notrecode/tui'],
        tables: [
          table(
            'apps/cli/src/contributed-loaders.gen.ts',
            ["export const contributedLoaders = new Map([['x', () => import('@notrecode/threads/cli/threads')]])"].join('\n'),
          ),
          table(
            'apps/cli/src/contract-loaders.gen.ts',
            ["import type { CliCommand } from '@notrecode/cli-plugin'", "export const a = () => import('@notrecode/drop/contracts')"].join('\n'),
          ),
          // The same package twice, and a table naming one the core already lists: the set is what a release installs.
          table('apps/cli/src/contributed-entries.gen.ts', ["export const b = () => import('@notrecode/drop/cli/drop')"].join('\n')),
        ],
      }),
      ['@notrecode/cli-plugin', '@notrecode/config', '@notrecode/drop', '@notrecode/threads', '@notrecode/tui'],
    )
  })

  it('judges a plugin dependency, never the client’s own libraries', () => {
    const manifest = {
      dependencies: {
        '@notrecode/threads': 'workspace:*',
        '@notrecode/drop': 'workspace:*',
        '@notrecode/runtime': 'workspace:*',
        '@notrecode/config': 'workspace:*',
        effect: '4.1.5',
      },
    }
    const declared = CliDependencies.declared({
      manifest,
      plugins: new Set(['@notrecode/threads', '@notrecode/drop']),
      expected: ['@notrecode/config', '@notrecode/threads'],
    })
    // `@notrecode/runtime` is the client's own API and `effect` is not a plugin: neither is the distribution's to decide.
    assert.deepStrictEqual(declared, ['@notrecode/config', '@notrecode/drop', '@notrecode/threads'])
  })

  it('reports both sides of a disagreement, so a stale declaration cannot hide behind a missing one', () => {
    assert.deepStrictEqual(CliDependencies.gap({ declared: ['@notrecode/drop', '@notrecode/tui'], expected: ['@notrecode/config', '@notrecode/tui'] }), [
      '@notrecode/config is in the release, not in the manifest',
      '@notrecode/drop is in the manifest, not in the release',
    ])
  })
})
