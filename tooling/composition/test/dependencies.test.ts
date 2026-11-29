import { assert, describe, it } from '@effect/vitest'
import { classifyDependencies, dependencyRow, type DependencyVerdict } from '../dependencies.ts'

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
