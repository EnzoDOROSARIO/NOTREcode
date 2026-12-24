import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Result } from 'effect'
import { KnipFindings } from '../findings.ts'
import { KnipGate } from '../gate.ts'

/** The findings the gate refused; the message of a run that failed for another reason. */
const refusedFor = (failure: { readonly message: string; readonly findings?: ReadonlyArray<string> }) => failure.findings ?? [failure.message]

describe('knip findings', () => {
  it('keys each finding by its deepest workspace and kind, the root package as `.`', () => {
    const findings = KnipFindings.of({
      workspaces: ['plugins/a', 'plugins/a/test', 'plugins/ab'],
      report: {
        issues: [
          { file: 'plugins/a/test/harness.ts', exports: [{ name: 'helper', line: 4 }] },
          { file: 'plugins/ab/src/x.ts', types: [{ name: 'Shape', line: 9 }] },
          { file: 'plugins/a/src/dead.ts', files: [{ name: 'plugins/a/src/dead.ts' }] },
          {
            file: 'tooling/x.ts',
            duplicates: [
              [
                { name: 'A', line: 2 },
                { name: 'B', line: 3 },
              ],
            ],
          },
          { file: 'plugins/a/package.json', dependencies: [{ name: 'left-pad', line: 7 }] },
        ],
      },
    })
    assert.deepStrictEqual(
      findings.map(finding => `${finding.code} | ${finding.filename}:${finding.labels[0]?.span.line} ${finding.message}`),
      [
        'plugins/a/test exports | plugins/a/test/harness.ts:4 unused exports helper',
        'plugins/ab types | plugins/ab/src/x.ts:9 unused types Shape',
        'plugins/a files | plugins/a/src/dead.ts:1 unused file',
        '. duplicates | tooling/x.ts:2 duplicate exports A, B',
        'plugins/a dependencies | plugins/a/package.json:7 unused dependencies left-pad',
      ],
    )
  })
})

const repositoryRoot = new URL('../../..', import.meta.url).pathname

const fixture = {
  'package.json': JSON.stringify({ name: 'fixture', private: true, type: 'module' }),
  'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
  'packages/a/package.json': JSON.stringify({ name: '@fixture/a', private: true, type: 'module', exports: { '.': './src/index.ts' } }),
  // The index uses its export rather than re-exporting it: with entry exports on, a re-export is reported as unused too.
  'packages/a/src/index.ts': "import { used } from './used.ts'\n\nconsole.log(used)\n",
  'packages/a/src/used.ts': 'export const used = 1\n',
  // The repository's knip.jsonc turns entry exports on; a fixture that leaves them off would report under other settings.
  'knip.jsonc': `${JSON.stringify({ includeEntryExports: true })}\n`,
}

// Side by side: each case waits on its own children, in its own folder.
describe.concurrent('knip gate', () => {
  // Spawns knip twice per step on a fresh fixture repository; a cold knip start takes about a second on a loaded machine.
  it.effect(
    'a planted unused export fails the gate with its file and line, --write never raises a cap, removing it passes again',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-knip-' })
        for (const [file, content] of Object.entries(fixture)) {
          yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
          yield* fs.writeFileString(path.join(root, file), content)
        }
        const capsPath = path.join(root, 'caps.json')
        yield* fs.writeFileString(capsPath, '{}\n')
        const check = (write: boolean) => Effect.result(KnipGate.check({ root, capsPath, knip: path.join(repositoryRoot, 'node_modules/.bin/knip'), write }))

        const clean = yield* check(false)
        assert.isTrue(Result.isSuccess(clean), 'the fixture starts without findings')

        yield* fs.writeFileString(path.join(root, 'packages/a/src/used.ts'), 'export const used = 1\nexport const planted = 2\n')
        const planted = yield* check(true)
        assert.isTrue(Result.isFailure(planted))
        if (Result.isFailure(planted)) {
          assert.deepStrictEqual(refusedFor(planted.failure), ['over cap: packages/a exports 1 > 0', '  packages/a/src/used.ts:2 unused exports planted'])
        }
        assert.strictEqual(yield* fs.readFileString(capsPath), '{}\n', '--write lowers caps only')

        yield* fs.writeFileString(path.join(root, 'packages/a/src/used.ts'), 'export const used = 1\n')
        yield* fs.writeFileString(capsPath, JSON.stringify({ 'packages/a exports': 3 }))
        const removed = yield* check(true)
        assert.isTrue(Result.isSuccess(removed))
        if (Result.isSuccess(removed)) assert.strictEqual(removed.success.lowerable, 1)
        assert.strictEqual(yield* fs.readFileString(capsPath), '{}\n', '--write drops a cap that reached zero')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

  // A warm knip cache records each file's resolved internal imports by absolute path (layout-key.ts), so a package that
  // moved after a run stays linked to its old directory and reads as unused. The cache location is keyed by the
  // workspace layout for that reason: this pins both the clean verdict and the fresh cache directory the move opens.
  it.effect(
    'a workspace that moved after a warm run reads its importers from a fresh cache',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-knip-move-' })
        const files = {
          'package.json': JSON.stringify({ name: 'fixture', private: true, type: 'module' }),
          'pnpm-workspace.yaml': 'packages:\n  - packages/*\n  - plugins/*\n',
          'knip.jsonc': `${JSON.stringify({ includeEntryExports: true })}\n`,
          'packages/a/package.json': JSON.stringify({
            name: '@fixture/a',
            private: true,
            type: 'module',
            exports: { '.': './src/index.ts' },
            dependencies: { '@fixture/b': 'workspace:*' },
          }),
          'packages/a/src/index.ts': "import { b } from '@fixture/b'\n\nconsole.log(b)\n",
          'packages/b/package.json': JSON.stringify({ name: '@fixture/b', private: true, type: 'module', exports: { '.': './src/index.ts' } }),
          'packages/b/src/index.ts': 'export const b = 1\n',
        }
        for (const [file, content] of Object.entries(files)) {
          yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
          yield* fs.writeFileString(path.join(root, file), content)
        }
        const capsPath = path.join(root, 'caps.json')
        yield* fs.writeFileString(capsPath, '{}\n')
        const check = () => Effect.result(KnipGate.check({ root, capsPath, knip: path.join(repositoryRoot, 'node_modules/.bin/knip'), write: false }))
        const cacheDirs = Effect.map(fs.readDirectory(path.join(root, 'node_modules/.cache')), entries =>
          entries.filter(entry => entry.startsWith('knip-')).toSorted(),
        )

        const before = yield* check()
        assert.isTrue(Result.isSuccess(before), 'the fixture starts without findings')
        const first = yield* cacheDirs
        assert.strictEqual(first.length, 1, 'the first run warms one layout-keyed cache')
        assert.match(first[0] ?? '', /^knip-[0-9a-f]{16}$/)

        yield* fs.makeDirectory(path.join(root, 'plugins'), { recursive: true })
        yield* fs.rename(path.join(root, 'packages/b'), path.join(root, 'plugins/b'))
        const after = yield* check()
        assert.isTrue(Result.isSuccess(after), Result.isFailure(after) ? refusedFor(after.failure).join('; ') : 'the moved package keeps its importers')
        const second = yield* cacheDirs
        assert.strictEqual(second.length, 1, 'one cache per checkout')
        assert.notStrictEqual(second[0], first[0], 'the move reads a fresh cache directory, not the warm one')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )
})
