import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { expect } from 'vitest'
import { lockfile, moduleFile, testFile, useTestSelectFixture } from './test-select-fixture.ts'

/**
 * `test-select.ts` answers "which test files must run" from Vitest's own record of what each file loaded
 * (`experimental.recordDependencies`), and refuses that answer when the record cannot carry it: a toolchain file, a file
 * added or deleted, or no record at all.
 *
 * `jj` is real, because that is the tool's contract: `jj diff` names what changed. The record in the fixture's own
 * `node_modules/.vitest` is what the change is matched against; the cases write it in Vitest's format, which
 * `test-select-recording.test.ts` holds to a real run. The scratch repository, the record and the `selection` helper are in `test-select-fixture.ts`; this file is the read traces concern.
 */

/** The scratch repository this file shares: `write` one fixture file, `next` a jj change, `recorded` the runtime map. */
const { fixture, selection, explained } = useTestSelectFixture()

/** The record of one whole `unit` run in a cache this file emptied first, so a case reads the record it just made. */
const freshRecord = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fixture.next
  yield* fs.remove(path.join(fixture.root, 'node_modules/.vitest'), { recursive: true, force: true })
  yield* fixture.recorded({
    'e.test.ts': ['b.ts'],
    'lib.test.ts': ['lib/one.ts'],
    'parts.test.ts': ['parts/one/view.ts'],
    'alias.test.ts': ['odd/one.ts'],
    'pkg/p.test.ts': ['pkg/p.ts'],
    'uses-pkg.test.ts': ['pkg/p.ts'],
  })
})

/** A unit file that finds its modules through one folder glob. */
const globTest = (pattern: string) =>
  `import { expect, it } from 'vitest'\n\nit('finds its modules', () => {\n  expect(Object.keys(import.meta.glob('${pattern}')).length).toBeGreaterThan(0)\n})\n`

/** A lockfile whose importers are the root and the workspace package `pkg`, so a path under `pkg/` has its own owner. */
const workspaceLockfile = lockfile('1.0.0').replace(
  '\npackages:',
  '\n  pkg:\n    dependencies:\n      left-pad:\n        specifier: 1.0.0\n        version: 1.0.0\n\npackages:',
)

const workspaceYaml = (leftPad: string, packages = ['pkg']) =>
  `packages:\n${packages.map(each => `  - ${each}\n`).join('')}\ncatalog:\n  left-pad: ${leftPad}\n`

/**
 * What main-check's traced run leaves beside the record (`reads.json`), written here as the selector reads it: the fixture's
 * own config loads no tracer, and the trace's shape, not how a run produced it, is what these cases pin.
 */
const traces = {
  version: 1,
  files: {
    'data.test.ts': { read: ['data.txt'], listed: [], probed: [] },
    'a.test.ts': { read: ['linked/notes.txt'], listed: ['lib', 'linked'], probed: [] },
    'b.test.ts': { read: [], listed: [], probed: ['conf/b.json'] },
    'e.test.ts': { read: [], listed: ['.'], probed: [] },
    'lib.test.ts': { read: [], listed: [], probed: [] },
    'parts.test.ts': { read: [], listed: [], probed: [] },
    'alias.test.ts': { read: [], listed: [], probed: [] },
    'pkg/p.test.ts': { read: [], listed: [], probed: [] },
    'uses-pkg.test.ts': { read: [], listed: [], probed: [] },
  },
}

/**
 * With a trace, a path no record names is answered by the unit files that read, listed or probed it, and a path nobody
 * traced by the files that name it in code or read its folder, named in `fallbacks`: never by its package or the whole project.
 */

describe('read traces', () => {
  it.live(
    'answers a modified data file with the files that read it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fixture.next
        yield* fixture.write('pkg/package.json', `${JSON.stringify({ name: 'pkg', private: true, type: 'module' }, undefined, 2)}\n`)
        yield* fixture.write('pkg/p.ts', moduleFile('p', 1))
        yield* fixture.write('pkg/p.test.ts', testFile('p'))
        yield* fixture.write('pkg/fixture.txt', 'one\n')
        yield* fixture.write('uses-pkg.test.ts', testFile('p').replace('./p.ts', './pkg/p.ts'))
        // Two fixtures the trace cases below read: a file that lists the repository root (`e.test.ts`), and a file that
        // loads `lib/` through a folder glob.
        yield* fixture.write('e.test.ts', testFile('b'))
        yield* fixture.write('lib/one.ts', moduleFile('one', 1))
        yield* fixture.write(
          'lib.test.ts',
          `import { expect, it } from 'vitest'\n\nit('loads the lib folder', async () => {\n  const modules = import.meta.glob('./lib/*.ts')\n  const module = await modules['./lib/one.ts']()\n  expect(module.one()).toBe(1)\n})\n`,
        )
        // One glob whose folder is a wildcard, from the repository root, and one behind an alias the selector cannot place.
        yield* fixture.write('parts/one/view.ts', moduleFile('view', 1))
        yield* fixture.write('parts.test.ts', globTest('/parts/*/view.ts'))
        yield* fixture.write('odd/one.ts', moduleFile('odd', 1))
        yield* fixture.write('alias.test.ts', globTest('#odd/*.ts'))
        // A tracked symlink: `a.test.ts` read and listed the folder through it, so its trace never names `behind/`.
        yield* fixture.write('behind/notes.txt', 'one\n')
        yield* fs.symlink('behind', path.join(fixture.root, 'linked'))
        yield* fixture.write('pnpm-lock.yaml', workspaceLockfile)
        yield* fixture.write('pnpm-workspace.yaml', workspaceYaml('1.0.0'))
        yield* freshRecord
        yield* fs.writeFileString(path.join(fixture.root, 'node_modules/.vitest/reads.json'), JSON.stringify(traces))
        yield* fixture.next
        yield* fixture.write('data.txt', 'three\n')
        expect(yield* explained()).toStrictEqual({
          _tag: 'Selected',
          files: ['data.test.ts'],
          recorded: 1,
          unrecorded: [],
          added: ['path-readers', 'traced-readers'],
          why: { 'data.test.ts': ['traced data.txt'] },
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )

  it.live(
    'runs a file whose modules are recorded and whose reads are not: nothing says it leaves the edited data alone',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { 'b.test.ts': _, ...others } = traces.files
        const reads = path.join(fixture.root, 'node_modules/.vitest/reads.json')
        yield* fixture.next
        yield* fixture.write('data.txt', 'four\n')
        yield* fs.writeFileString(reads, JSON.stringify({ ...traces, files: others }))
        const answer = yield* explained().pipe(Effect.ensuring(Effect.orDie(fs.writeFileString(reads, JSON.stringify(traces)))))
        expect(answer).toMatchObject({ _tag: 'Selected', files: ['b.test.ts', 'data.test.ts'], unrecorded: ['b.test.ts'] })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers an edit behind a tracked symlink, and of the symlink, with the files that read through it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const link = path.join(fixture.root, 'linked')
        const why = Effect.suspend(() => explained()).pipe(Effect.map(answer => (answer._tag === 'Selected' ? answer.why : answer)))
        yield* fixture.next
        yield* fixture.write('behind/notes.txt', 'two\n')
        expect(yield* why, 'a file read through the link').toStrictEqual({ 'a.test.ts': ['traced behind/notes.txt'] })
        yield* fixture.next
        yield* fixture.write('behind/added.txt', 'one\n')
        expect(yield* why, 'a folder listed through the link').toMatchObject({ 'a.test.ts': ['traced behind/added.txt'] })
        yield* fixture.next
        yield* fs.remove(link)
        yield* fs.symlink('lib', link)
        expect(yield* why, 'the link itself').toMatchObject({ 'a.test.ts': ['traced linked'] })
        yield* fs.remove(link)
        yield* fs.symlink('behind', link)
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers an added data file with its probers and the listers of every folder up to the nearest one that existed',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fixture.next
        // `lib/` holds a recorded module, so only its listing changes. `conf/` is new: the root's listing changes too,
        // although `b.test.ts` probed a path inside it.
        yield* fixture.write('lib/table.json', '{}\n')
        yield* fixture.write('conf/b.json', '{}\n')
        expect(yield* explained()).toStrictEqual({
          _tag: 'Selected',
          files: ['a.test.ts', 'b.test.ts', 'e.test.ts'],
          recorded: 3,
          unrecorded: [],
          added: ['path-readers', 'traced-readers'],
          why: { 'a.test.ts': ['traced lib/table.json'], 'b.test.ts': ['traced conf/b.json'], 'e.test.ts': ['traced conf/b.json'] },
        })
        yield* fs.remove(path.join(fixture.root, 'lib/table.json'))
        yield* fs.remove(path.join(fixture.root, 'conf'), { recursive: true })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers a modified data file only a probe names with the files that probed it: a child or a copy read it unseen',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fixture.write('conf/b.json', '{}\n')
        yield* fixture.next
        yield* fixture.write('conf/b.json', '{ "a": 1 }\n')
        expect(yield* explained()).toMatchObject({ files: ['b.test.ts'], why: { 'b.test.ts': expect.arrayContaining(['probed conf/b.json']) } })
        yield* fs.remove(path.join(fixture.root, 'conf'), { recursive: true })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers an added module with the tests that glob its folder too: Vite lists it in the main process, which no trace sees',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fixture.next
        yield* fixture.write('lib/two.ts', moduleFile('two', 2))
        expect(yield* explained()).toStrictEqual({
          _tag: 'Selected',
          files: ['a.test.ts', 'lib.test.ts'],
          recorded: 2,
          unrecorded: [],
          added: ['folder-loaders', 'traced-readers'],
          why: { 'a.test.ts': ['traced lib/two.ts'], 'lib.test.ts': ['folder-loader lib/two.ts'] },
        })
        yield* fs.remove(path.join(fixture.root, 'lib/two.ts'))
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers an added module with no glob whose pattern cannot match it, although the glob loaded a sibling',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const why = Effect.suspend(() => explained()).pipe(Effect.map(answer => (answer._tag === 'Selected' ? answer.why : answer)))
        yield* fixture.next
        // Gate 3908 (2026-12-25): a new server module beside `ui-metadata.ts` put three web tests, which glob only that
        // name, behind it, and the gate then reported them as linked tests it left out.
        yield* fixture.write('parts/one/helper.ts', moduleFile('helper', 1))
        expect(yield* why, 'a sibling the pattern does not match').toStrictEqual({})
        yield* fs.remove(path.join(fixture.root, 'parts/one/helper.ts'))
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers an added module with the globs whose pattern matches it in a folder no test loaded, and keeps a glob it cannot read',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const why = Effect.suspend(() => explained()).pipe(Effect.map(answer => (answer._tag === 'Selected' ? answer.why : answer)))
        yield* fixture.next
        yield* fixture.write('parts/two/view.ts', moduleFile('view', 2))
        expect(yield* why, 'a match in a folder no test loaded').toStrictEqual({ 'parts.test.ts': ['folder-loader parts/two/view.ts'] })
        yield* fixture.write('parts/two/helper.ts', moduleFile('helper', 2))
        expect(yield* why, 'the reason names the matching module alone').toStrictEqual({ 'parts.test.ts': ['folder-loader parts/two/view.ts'] })
        yield* fs.remove(path.join(fixture.root, 'parts/two'), { recursive: true })
        yield* fixture.write('odd/two.ts', moduleFile('two', 2))
        expect(yield* why, 'a pattern the selector cannot place').toStrictEqual({ 'alias.test.ts': ['folder-loader odd/two.ts'] })
        yield* fs.remove(path.join(fixture.root, 'odd/two.ts'))
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers a deleted file with its readers, the listers of its folder and the files that loaded it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fixture.next
        yield* fs.remove(path.join(fixture.root, 'data.txt'))
        yield* fs.remove(path.join(fixture.root, 'b.ts'))
        expect(yield* explained()).toStrictEqual({
          _tag: 'Selected',
          files: ['b.test.ts', 'data.test.ts', 'e.test.ts'],
          recorded: 3,
          unrecorded: [],
          added: ['path-readers', 'traced-readers'],
          why: {
            'b.test.ts': ['imports b.ts'],
            'data.test.ts': ['traced data.txt'],
            'e.test.ts': ['imports b.ts', 'traced b.ts', 'traced data.txt'],
          },
        })
        yield* fixture.write('data.txt', 'three\n')
        yield* fixture.write('b.ts', moduleFile('b', 29))
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers a data file nobody traced, named or listed with no file, not its package, and names it in fallbacks',
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.write('pkg/fixture.txt', 'two\n')
        expect(yield* explained()).toStrictEqual({
          _tag: 'Selected',
          files: [],
          recorded: 0,
          unrecorded: [],
          added: ['path-readers', 'package-fallback'],
          fallbacks: ['pkg/fixture.txt'],
          why: {},
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    "answers a workspace package's manifest edit with the package's files and every file that loaded one of its modules",
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.write(
          'pkg/package.json',
          `${JSON.stringify({ name: 'pkg', private: true, type: 'module', imports: { '#p': './p.ts' } }, undefined, 2)}\n`,
        )
        expect(yield* explained()).toStrictEqual({
          _tag: 'Selected',
          files: ['pkg/p.test.ts', 'uses-pkg.test.ts'],
          recorded: 2,
          unrecorded: [],
          added: ['package-consumers'],
          why: { 'pkg/p.test.ts': ['package-consumer'], 'uses-pkg.test.ts': ['package-consumer'] },
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers a catalog-only workspace edit with nothing the lockfile does not name, and refuses one that moves the package globs',
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.write('pnpm-workspace.yaml', workspaceYaml('1.1.0'))
        expect(yield* explained()).toStrictEqual({ _tag: 'Selected', files: [], recorded: 0, unrecorded: [], why: {} })
        yield* fixture.write('pnpm-workspace.yaml', workspaceYaml('1.0.0', ['pkg', 'other']))
        expect(yield* selection(), 'a moved package glob').toStrictEqual({ _tag: 'Full', reason: 'toolchain', paths: ['pnpm-workspace.yaml'] })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})
