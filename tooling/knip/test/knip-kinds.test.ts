import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Result } from 'effect'
import { KnipGate } from '../gate.ts'

/**
 * The issue kinds dshfiles fails on and notrecode only plumbed: a dependency a file imports without declaring it, a binary
 * a script runs without a package providing it, and an import that resolves to nothing. Each fixture is planted in a
 * repository knip can scan (a root workspace, one package, one reached file), because knip reports nothing for a file
 * nothing imports and skips workspaces that configure none. The config also sets `includeEntryExports`, as the
 * repository's does: a fixture that left it off would report under other settings than the gate's and still pass.
 */

const repositoryRoot = new URL('../../..', import.meta.url).pathname

/**
 * `knip.jsonc`: the gate's settings (entry exports on, every kind in `findings.ts`) on knip's defaults as TypeScript
 * callers see them (no `main`/`bin` entry, so a package's `index.ts` is scanned like any other project file), plus the
 * one setting a case exercises.
 */
const knipConfig = (extra: { readonly ignoreDependencies?: ReadonlyArray<string> }): string =>
  `${JSON.stringify(
    {
      include: ['files', 'dependencies', 'devDependencies', 'unlisted', 'binaries', 'unresolved', 'exports', 'types'],
      includeEntryExports: true,
      workspaces: { '.': { entry: [], project: ['*.{ts,mjs}'] }, 'packages/*': { entry: [], project: ['**/*.{ts,mjs}'] } },
      ...extra,
    },
    null,
    2,
  )}\n`

interface Fixture {
  readonly knip: string
  readonly files: Readonly<Record<string, string>>
  /** The reason the gate fails, as `over cap: <key>` and the `file:line message` lines it prints below it. */
  readonly findings: ReadonlyArray<string>
}

const dependency = { name: '@fixture/a', private: true, type: 'module', exports: { '.': './src/index.ts' } }

const fixtures: ReadonlyArray<Fixture> = [
  {
    // knip skips a workspace whose package.json configures neither scripts nor dependencies (workspace.ts), so the
    // dependency is declared on the root package, which knip always keeps.
    knip: knipConfig({ ignoreDependencies: ['^@notrecode/'] }),
    files: {
      'package.json': JSON.stringify({ name: 'fixture', private: true, type: 'module' }, null, 2),
      'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
      'packages/a/package.json': JSON.stringify(dependency, null, 2),
      'packages/a/src/index.ts': "import { pad } from 'left-pad'\n\nconsole.log(pad)\n",
    },
    findings: ['over cap: packages/a unlisted 1 > 0', '  packages/a/src/index.ts:1 unused unlisted left-pad'],
  },
  {
    knip: knipConfig({}),
    files: {
      'package.json': JSON.stringify({ name: 'fixture', private: true, type: 'module', scripts: { check: 'missing-tool --color always' } }, null, 2),
      'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
      'packages/a/package.json': JSON.stringify(dependency, null, 2),
      'packages/a/src/index.ts': 'console.log(1)\n',
    },
    findings: ['over cap: . binaries 1 > 0', '  package.json:1 unused binaries missing-tool'],
  },
  {
    knip: knipConfig({}),
    files: {
      'package.json': JSON.stringify({ name: 'fixture', private: true, type: 'module' }, null, 2),
      'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
      'packages/a/package.json': JSON.stringify(dependency, null, 2),
      'packages/a/src/index.ts': "import './missing.ts'\n",
    },
    findings: ['over cap: packages/a unresolved 1 > 0', '  packages/a/src/index.ts:1 unused unresolved ./missing.ts'],
  },
]

const plant = (input: { readonly root: string; readonly fixture: Fixture }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.join(input.root, 'knip.jsonc'), input.fixture.knip)
    for (const [file, content] of Object.entries(input.fixture.files)) {
      yield* fs.makeDirectory(path.dirname(path.join(input.root, file)), { recursive: true })
      yield* fs.writeFileString(path.join(input.root, file), content)
    }
    yield* fs.writeFileString(path.join(input.root, 'caps.json'), '{}\n')
  })

/**
 * The gate judges `tooling/knip/caps.json` and its hint names `knip.jsonc`, so what a planted kind proves is the finding
 * itself: the key it counts under and the `file:line` line the fix needs. A gate that dropped the kind from
 * `KnipFindings` (`itemTypes`), or knip run without it, reports nothing and fails these.
 */
describe('knip gate: the kinds dshfiles fails on', () => {
  // One knip run per fixture over a one-package repository: a second or two each, longer on a loaded machine.
  it.effect(
    'an unlisted dependency, a foreign binary and an unresolved import are each reported by the gate',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const knip = path.join(repositoryRoot, 'node_modules/.bin/knip')
        for (const fixture of fixtures) {
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-knip-kinds-' })
          yield* plant({ root, fixture })
          const result = yield* Effect.result(KnipGate.check({ root, capsPath: path.join(root, 'caps.json'), knip, write: false }))
          assert.isTrue(Result.isFailure(result))
          if (Result.isFailure(result)) {
            assert.deepStrictEqual('findings' in result.failure ? result.failure.findings : [result.failure.message], fixture.findings)
            assert.match('hint' in result.failure ? result.failure.hint : '', /knip\.jsonc/)
          }
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
