import * as NodeServices from '@effect/platform-node/NodeServices'
import { afterAll, beforeAll, describe, it } from '@effect/vitest'
import { contribute, definePlugin, type KernelShape, makeKernel } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { Duration, Effect, FileSystem, Option, Path, Schema, Stream, type Scope } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { expect } from 'vitest'
import { checksSelect } from '../src/contracts.ts'
import { projectChecksPlugin } from '../src/index.ts'
import { select } from '../src/test-select.ts'

/**
 * `test-select.ts` answers "which test files must run" from Vitest's own record of what each file loaded
 * (`experimental.recordDependencies`), and refuses that answer when the record cannot carry it: a toolchain file, a file
 * added or deleted, or no record at all.
 *
 * Real processes, because that is the tool's contract: `jj diff` names what changed, and the record in the fixture's own
 * `node_modules/.vitest` is what the change is matched against. One scratch jj repository for the whole file — the
 * recording run is a Vitest child this file pays once — and each case opens a new jj change, so its diff is only its own
 * edit.
 */

const repo = new URL('../../../', import.meta.url).pathname

interface CommandResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
}

/**
 * One child process, bounded by a timeout; a timeout kills it and reports `timedOut`, never a code of 0. The same shape
 * `test-select.ts` runs its own commands with, written here because a plugin's test may not import `tooling/land`.
 */
const run = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env?: Record<string, string | undefined> | undefined
  readonly timeout: Duration.Input
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, env: input.env, extendEnv: true }))
      const finished = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      ).pipe(Effect.timeoutOption(input.timeout))
      return yield* Option.match(finished, {
        onNone: (): Effect.Effect<CommandResult> => Effect.succeed({ code: -1, stdout: '', stderr: '', timedOut: true }),
        onSome: ([code, stdout, stderr]) => Effect.succeed({ code: Number(code), stdout, stderr, timedOut: false }),
      })
    }),
  )

/**
 * The fixture's manifest, the toolchain edit a later case makes to it (`imports` moves what a specifier resolves to), and
 * the edit after it that only touches `scripts`, which no module can see.
 */
const manifest = `${JSON.stringify({ name: 'test-select-fixture', private: true, type: 'module' }, undefined, 2)}\n`
const editedManifest = manifest.replace('"type": "module"', '"type": "module", "imports": { "#a": "./a.ts" }')
const scriptsManifest = editedManifest.replace('"type": "module"', '"type": "module", "scripts": { "fixture": "vitest" }')

/**
 * A unit test that finds a path of the checkout relative to itself, the way a test that reads an image, a note or the
 * manifest has to; `also` is a word its source carries too (the manifest field it reads).
 */
const namingTestFile = (path: string, also = '') =>
  `import { expect, it } from 'vitest'\n\nit('names ${path} ${also}', () => {\n  expect(new URL('./${path}', import.meta.url).pathname.length).toBeGreaterThan(0)\n})\n`

/**
 * One `unit` project whose records land inside the fixture, never in this checkout's own cache. Its config imports
 * `fixture-include.ts` and its global setup imports `setup-helper.ts`, so the record names both as the project's own
 * inputs: editing either decides which files run, exactly as editing the config file itself does.
 */
const config = `import { defineConfig } from 'vitest/config'
import { include } from './fixture-include.ts'

export default defineConfig({
  cacheDir: 'node_modules/.vitest',
  test: { experimental: { recordDependencies: true }, projects: [{ test: { name: 'unit', include, globalSetup: ['global-setup.ts'] } }] },
})
`

/** The config's own import: the include list, and the edit that changes which files the project collects. */
const includeFile = `export const include = ['*.test.ts', 'pkg/*.test.ts']\n`
/** The global setup and the module it imports: the second input a record names for the project. */
const globalSetupFile = `import { label } from './setup-helper.ts'\n\nexport default (): void => {\n  void label\n}\n`
const setupHelperFile = `export const label = 'fixture'\n`

/** Two modules with one test file each, so a selection is one file or neither. The value the module returns changes
 * between cases while the test stays green: only what a file loaded decides the selection, never what it returns. */
const moduleFile = (name: string, value: number) => `export const ${name} = (): number => ${value}\n`

/** A one-importer lockfile v9 resolving one package at `version`. */
const lockfile = (version: string) =>
  [
    "lockfileVersion: '9.0'",
    '',
    'importers:',
    '',
    '  .:',
    '    dependencies:',
    '      left-pad:',
    `        specifier: ${version}`,
    `        version: ${version}`,
    '',
    'packages:',
    '',
    `  left-pad@${version}:`,
    `    resolution: {integrity: sha512-${version}}`,
    '',
    'snapshots:',
    '',
    `  left-pad@${version}: {}`,
    '',
  ].join('\n')
const testFile = (name: string) =>
  `import { expect, it } from 'vitest'\nimport { ${name} } from './${name}.ts'\n\nit('${name}', () => {\n  expect(${name}()).toBeGreaterThan(0)\n})\n`

/**
 * A unit test that reads a data file at run time, through the Effect filesystem, and imports it from nowhere: the record
 * lists what a test file imported, and a read is not an import, so no record can name this file as its input.
 */
const dataTestFile = `import * as NodeServices from '@effect/platform-node/NodeServices'\nimport { Effect, FileSystem } from 'effect'\nimport { expect, it } from 'vitest'\n\nit('reads the fixture data', async () => {\n  const contents = await Effect.runPromise(\n    Effect.gen(function* () {\n      const fs = yield* FileSystem.FileSystem\n      return yield* fs.readFileString(new URL('./data.txt', import.meta.url).pathname)\n    }).pipe(Effect.provide(NodeServices.layer)),\n  )\n  expect(contents.length).toBeGreaterThan(0)\n})\n`

const build = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectory({ prefix: 'test-select-' })
  const write = (relative: string, contents: string) =>
    Effect.gen(function* () {
      const target = path.join(root, relative)
      yield* fs.makeDirectory(path.dirname(target), { recursive: true })
      yield* fs.writeFileString(target, contents)
    })
  // jj reads `JJ_CONFIG` in place of the user's own files: a scratch repository needs no identity from this machine.
  yield* write('jj-config.toml', 'user.name = "Test Select"\nuser.email = "test-select@example.invalid"\n')
  const env = { JJ_CONFIG: path.join(root, 'jj-config.toml') }
  const jj = (args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const result = yield* run({ command: 'jj', args, cwd: root, env, timeout: '30 seconds' })
      expect(result.code, `jj ${args.join(' ')}: ${result.stdout}${result.stderr}`).toBe(0)
    })
  yield* write('.gitignore', 'node_modules/\njj-config.toml\n')
  yield* write('package.json', manifest)
  yield* write('vitest.config.ts', config)
  yield* write('fixture-include.ts', includeFile)
  yield* write('global-setup.ts', globalSetupFile)
  yield* write('setup-helper.ts', setupHelperFile)
  yield* write('a.ts', moduleFile('a', 1))
  yield* write('b.ts', moduleFile('b', 2))
  yield* write('g.ts', moduleFile('g', 5))
  yield* write('a.test.ts', testFile('a'))
  yield* write('b.test.ts', testFile('b'))
  // A data file one test file reads at run time, and the test that reads it: both are tracked, and no record names the
  // data file, because a read leaves no module edge behind.
  yield* write('data.txt', 'one\n')
  yield* write('data.test.ts', dataTestFile)
  // The fixture resolves `vitest` through its own `node_modules`, so the records it writes stay inside the fixture.
  yield* fs.makeDirectory(path.join(root, 'node_modules'), { recursive: true })
  yield* fs.symlink(path.join(repo, 'node_modules/vitest'), path.join(root, 'node_modules/vitest'))
  // The data test reads through the Effect filesystem, so the fixture resolves what it imports from this checkout too.
  yield* fs.symlink(path.join(repo, 'node_modules/effect'), path.join(root, 'node_modules/effect'))
  yield* fs.symlink(path.join(repo, 'node_modules/@effect'), path.join(root, 'node_modules/@effect'))
  yield* jj(['git', 'init'])
  yield* jj(['describe', '-m', 'base'])
  // The base change holds the whole fixture; every case opens a new change on top of it, so `@-` is the base.
  yield* jj(['new'])
  const next = jj(['new'])
  // The `unit` project, all of it or only the files named: any run refreshes the record, and one file's run is what a
  // reader does between two selections of the same change.
  const runUnit = (files: ReadonlyArray<string> = []) =>
    Effect.gen(function* () {
      const result = yield* run({
        command: 'node',
        args: [path.join(repo, 'node_modules/vitest/vitest.mjs'), 'run', '--project', 'unit', ...files],
        cwd: root,
        env: { ...env, CI: '1', NO_COLOR: '1' },
        timeout: '120 seconds',
      })
      expect(result.code, `the recording run: ${result.stdout}${result.stderr}`).toBe(0)
    })
  return { root, write, next, run: runUnit, record: runUnit() }
})

/** The scratch repository this file shares: `write` one fixture file, `next` a jj change, `record` the runtime map. */
type Fixture = Effect.Success<typeof build>

let fixture: Fixture

beforeAll(
  () =>
    Effect.runPromise(build.pipe(Effect.provide(NodeServices.layer))).then(built => {
      fixture = built
    }),
  60_000,
)

afterAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* Effect.ignore(fs.remove(fixture.root, { recursive: true, force: true }))
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
)

/** The tool's own answer, in this file's scratch repository: the selection, without the checkout and base around it. */
const selection = (base = '@-') => select({ base, directory: fixture.root }).pipe(Effect.map(answer => answer.selection))

describe('test selection', () => {
  it.live(
    'runs the whole unit project when no record exists, because nothing can answer for it',
    () =>
      Effect.gen(function* () {
        yield* fixture.write('a.ts', moduleFile('a', 7))
        expect(yield* selection()).toStrictEqual({ _tag: 'Full', reason: 'no-record', paths: [] })
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'answers from the record: an edit to one module selects only the test file that loaded it',
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.record
        yield* fixture.next
        yield* fixture.write('b.ts', moduleFile('b', 3))
        expect(yield* selection()).toStrictEqual({ _tag: 'Selected', files: ['b.test.ts'], recorded: 1, unrecorded: [] })
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'answers the same change twice: the selection is the change against --base, not what ran last',
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.record
        yield* fixture.next
        yield* fixture.write('a.ts', moduleFile('a', 11))
        expect(yield* selection(), 'the first selection').toStrictEqual({ _tag: 'Selected', files: ['a.test.ts'], recorded: 1, unrecorded: [] })
        // Running what it selected refreshes the record; the change against `--base` did not move.
        yield* fixture.run(['a.test.ts'])
        expect(yield* selection(), 'the selection after the run it handed over').toStrictEqual({
          _tag: 'Selected',
          files: ['a.test.ts'],
          recorded: 1,
          unrecorded: [],
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'runs every unit file the record does not know, including one the change never touched',
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.write('d.ts', moduleFile('d', 1))
        yield* fixture.write('d.test.ts', testFile('d'))
        yield* fixture.next
        yield* fixture.write('a.ts', moduleFile('a', 13))
        expect(yield* selection()).toStrictEqual({
          _tag: 'Selected',
          files: ['a.test.ts', 'd.test.ts'],
          recorded: 1,
          unrecorded: ['d.test.ts'],
        })
        // Recorded here, so the cases below are decided by their own edit and not by this file's missing record.
        yield* fixture.run(['d.test.ts'])
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'refuses the record when the change touches a module the config that decides which files run imports',
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.write('fixture-include.ts', `export const include = ['*.test.ts', 'pkg/*.test.ts', 'never-*.test.ts']\n`)
        expect(yield* selection()).toStrictEqual({ _tag: 'Full', reason: 'toolchain', paths: ['fixture-include.ts'] })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'refuses the record when the change touches a module the global setup imports',
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.write('setup-helper.ts', `export const label = 'edited'\n`)
        expect(yield* selection()).toStrictEqual({ _tag: 'Full', reason: 'toolchain', paths: ['setup-helper.ts'] })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers a new unit test file with the file itself, not with the whole project',
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.write('e.test.ts', testFile('b'))
        expect(yield* selection()).toStrictEqual({
          _tag: 'Selected',
          files: ['e.test.ts'],
          recorded: 0,
          unrecorded: ['e.test.ts'],
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers a root manifest edit with the root package consumers, and refuses it when it moves the test runner or pnpm',
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.write('package.json', editedManifest)
        // `imports` resolves only for modules under the root manifest: every unit file the root package owns runs.
        expect(yield* selection()).toStrictEqual({
          _tag: 'Selected',
          files: ['a.test.ts', 'b.test.ts', 'd.test.ts', 'data.test.ts', 'e.test.ts'],
          recorded: 4,
          unrecorded: ['e.test.ts'],
          added: ['package-consumers'],
        })
        const withField = (field: string, value: string | Readonly<Record<string, string>>) =>
          editedManifest.replace('"private": true', `"private": true, "${field}": ${JSON.stringify(value)}`)
        yield* fixture.write('package.json', withField('devDependencies', { vitest: '4.0.0' }))
        expect(yield* selection(), 'a moved vitest dependency').toStrictEqual({ _tag: 'Full', reason: 'toolchain', paths: ['package.json'] })
        yield* fixture.write('package.json', withField('packageManager', 'pnpm@12.0.0'))
        expect(yield* selection(), 'a moved pnpm').toStrictEqual({ _tag: 'Full', reason: 'toolchain', paths: ['package.json'] })
        yield* fixture.write('package.json', editedManifest)
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'answers a manifest edit outside what resolves modules with the files that name the manifest, and reads a lockfile edit instead of refusing it',
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.write('manifest-reader.test.ts', namingTestFile('package.json', 'scripts'))
        yield* fixture.next
        yield* fixture.record
        yield* fixture.next
        yield* fixture.write('package.json', scriptsManifest)
        expect(yield* selection()).toStrictEqual({
          _tag: 'Selected',
          files: ['manifest-reader.test.ts'],
          recorded: 1,
          unrecorded: [],
          added: ['path-readers'],
        })
        yield* fixture.write('pnpm-lock.yaml', lockfile('1.0.0'))
        expect(yield* selection(), 'an added lockfile').toStrictEqual({ _tag: 'Full', reason: 'toolchain', paths: ['pnpm-lock.yaml'] })
        yield* fixture.next
        yield* fixture.write('pnpm-lock.yaml', lockfile('1.1.0'))
        const bumped = yield* selection()
        expect(bumped._tag === 'Selected' ? bumped.added : bumped, 'a version bump the root importer resolves').toContain('lockfile-consumers')
        expect(bumped._tag === 'Selected' ? bumped.files : []).toContain('manifest-reader.test.ts')
        yield* fixture.write('pnpm-lock.yaml', lockfile('1.0.0').replaceAll('left-pad', 'vitest'))
        expect(yield* selection(), 'a bump of the test runner').toStrictEqual({
          _tag: 'Full',
          reason: 'toolchain',
          paths: ['pnpm-lock.yaml (vitest or a package it depends on)'],
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers a plan note with the files that name it, and a picture with the capture check only, never the whole project',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fixture.next
        yield* fixture.write('shots.test.ts', namingTestFile('shots/home.png'))
        yield* fixture.write('notes.test.ts', namingTestFile('plans/notes.md'))
        yield* fixture.write('plans/notes.md', '# Notes\n')
        yield* fixture.next
        yield* fixture.record
        yield* fixture.next
        yield* fixture.write('shots/home.png', 'png')
        yield* fixture.write('plans/notes.md', '# Notes, edited\n')
        const picked = { _tag: 'Selected', recorded: 1, unrecorded: [], added: ['path-readers'] }
        expect(yield* selection()).toStrictEqual({ ...picked, files: ['notes.test.ts'] })
        yield* fixture.next
        yield* fs.remove(path.join(fixture.root, 'plans/notes.md'))
        expect(yield* selection(), 'a deleted note').toStrictEqual({ ...picked, recorded: 1, files: ['notes.test.ts'] })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers an added module with the files that loaded its folder, and refuses an added data file',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fixture.next
        yield* fixture.write('lib/one.ts', moduleFile('one', 1))
        yield* fixture.write(
          'lib.test.ts',
          `import { expect, it } from 'vitest'\n\nit('loads the lib folder', async () => {\n  const module = await import('./lib/one.ts')\n  expect(module.one()).toBe(1)\n})\n`,
        )
        yield* fixture.next
        yield* fixture.record
        yield* fixture.next
        // Nothing imports `lib/two.ts` yet: the file that loaded its folder is the one a folder-finding loader would be.
        yield* fixture.write('lib/two.ts', moduleFile('two', 2))
        expect(yield* selection()).toStrictEqual({ _tag: 'Selected', files: ['lib.test.ts'], recorded: 1, unrecorded: [], added: ['folder-loaders'] })
        yield* fs.remove(path.join(fixture.root, 'lib/two.ts'))
        yield* fixture.write('lib/table.json', '{}\n')
        expect(yield* selection(), 'an added data file').toStrictEqual({ _tag: 'Full', reason: 'added', paths: ['lib/table.json'] })
        yield* fs.remove(path.join(fixture.root, 'lib/table.json'))
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'refuses the record when the change modifies a file no record names, even one a test file reads at run time',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fixture.next
        yield* fixture.record
        yield* fixture.next
        // Only the data file moves: it is tracked, it is not a unit test file, and no record lists it as a module,
        // because the test file that reads it imports nothing from it. A runtime read is not an import, so an empty
        // selection here would be a missed test.
        yield* fs.writeFileString(path.join(fixture.root, 'data.txt'), 'two\n')
        expect(yield* selection()).toStrictEqual({ _tag: 'Full', reason: 'unrecorded-input', paths: ['data.txt'] })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'refuses the record when the change deletes a file',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fixture.next
        yield* fs.remove(path.join(fixture.root, 'a.ts'))
        expect(yield* selection()).toStrictEqual({ _tag: 'Full', reason: 'deleted', paths: ['a.ts'] })
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'refuses the record when the change renames a module: every file that imports the source breaks',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // The case above deleted `a.ts`; commit that, then give the rename a source in a commit of its own.
        yield* fixture.next
        yield* fixture.write('a.ts', moduleFile('a', 1))
        yield* fixture.next
        yield* fs.remove(path.join(fixture.root, 'a.ts'))
        yield* fixture.write('renamed.ts', moduleFile('a', 1))
        // jj prints one rename; to the tree it is the source deleted and the target added, as `git diff --no-renames`
        // says. The target is a module its folder's loaders would answer for, but the files that import the source break.
        expect(yield* selection()).toStrictEqual({ _tag: 'Full', reason: 'deleted', paths: ['a.ts'] })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})

/** An exposure host: `tools.exposed` answers with what every other plugin contributes to it. */
const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** The workspace a real workspace plugin reports: one directory, the fixture's own `sub/` folder. */
const workspaceAt = (root: string) =>
  definePlugin({
    id: 'workspace-fixture',
    version: '1.0.0',
    operations: [workspaceRoot],
    setup: Effect.succeed([contribute(workspaceRoot).impl({ name: 'fixture', strength: 'default', run: () => Effect.succeed({ root }) })]),
  })

/**
 * One kernel per case on a temp SQLite file: the exposure host, a workspace rooted at `root`, and the plugin under
 * test. The thread's workspace is deliberately a subfolder of the checkout, so the operation has to resolve the
 * checkout itself rather than assume its cwd is the root.
 */
const withKernel = <A, E>(root: string, body: (kernel: KernelShape) => Effect.Effect<A, E, Scope.Scope>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-select-' })
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, workspaceAt(root), projectChecksPlugin({})])
      return yield* body(kernel)
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(directory, 'select.db') })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('checks.select', () => {
  it.live(
    'answers from a folder inside the checkout, and names the checkout and the base it read',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // An earlier case deleted `a.ts`: restore it, then record the whole project again so every fixture file is known.
        yield* fixture.write('a.ts', moduleFile('a', 17))
        yield* fixture.next
        yield* fixture.write('sub/.keep', '')
        yield* fixture.next
        yield* fixture.record
        yield* fixture.next
        // `e.test.ts`, which an earlier case added, loads `b`; `a` is the module exactly one recorded file loads.
        yield* fixture.write('a.ts', moduleFile('a', 21))
        const answer = yield* withKernel(path.join(fixture.root, 'sub'), kernel => kernel.invoke(checksSelect, {}))
        expect(answer).toStrictEqual({
          root: yield* fs.realPath(fixture.root),
          base: '@-',
          changed: ['a.ts'],
          selection: { _tag: 'Selected', files: ['a.test.ts'], recorded: 1, unrecorded: [] },
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )

  it.live(
    'is exposed as one tool entry, which is what generates the agent tool, the MCP tool and `mao checks select`',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const exposed = yield* withKernel(path.join(fixture.root, 'sub'), kernel => kernel.invoke(toolsExposed, {}))
        const entry = exposed.find(each => each._tag === 'Tool' && each.operation === checksSelect.id)
        expect(entry, 'a Tool entry for checks.select').toBeDefined()
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'refuses a folder outside any checkout, with the hint that names the recovery',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const outside = yield* fs.makeTempDirectoryScoped({ prefix: 'not-a-checkout-' })
        const error = yield* withKernel(path.join(fixture.root, 'sub'), kernel => Effect.flip(kernel.invoke(checksSelect, { directory: outside })))
        expect(error._tag).toBe('TestSelectFailed')
        expect(error.hint).toContain('inside the repository')
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})

/**
 * Vitest's record, as the cases below rewrite it: the same JSON, one dependency index pointed at a module its own list
 * does not have. Everything else in the file is kept, so what a case leaves behind is the record a crash or a partial
 * write produces, not a second format this tool invented.
 */
const StoredRecord = Schema.Struct({
  version: Schema.Number,
  projects: Schema.Record(
    Schema.String,
    Schema.Struct({
      modules: Schema.optionalKey(Schema.Array(Schema.String)),
      config: Schema.optionalKey(Schema.Struct({ at: Schema.optionalKey(Schema.Number), deps: Schema.Array(Schema.Number) })),
      globalSetup: Schema.optionalKey(Schema.Struct({ at: Schema.optionalKey(Schema.Number), deps: Schema.Array(Schema.Number) })),
      files: Schema.Record(Schema.String, Schema.Struct({ at: Schema.optionalKey(Schema.Number), deps: Schema.Array(Schema.Number) })),
    }),
  ),
})
type StoredRecord = typeof StoredRecord.Type

const decodeRecord = (text: string) => Schema.decodeUnknownSync(Schema.fromJsonString(StoredRecord))(text)
const encodeRecord = (record: StoredRecord) => Schema.encodeSync(Schema.fromJsonString(StoredRecord))(record)

/** The `unit` project of one decoded record, the only project every corruption below touches. */
const unitOf = (record: StoredRecord) => {
  const unit = record.projects['unit']
  if (unit === undefined) throw new Error('the recorded fixture has no unit project')
  return unit
}

/**
 * One whole `unit` run recorded from a cache this file emptied first, so a case reads the record it just made: `next`
 * opens a change, the recording run writes the record, and the change stays empty.
 */
const freshRecord = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  yield* fixture.next
  yield* fs.remove(path.join(fixture.root, 'node_modules/.vitest'), { recursive: true, force: true })
  yield* fixture.record
})

/** The one record the last run wrote, with the directory that holds it: its hash is Vitest's, never this file's. */
const onlyRecord = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.join(fixture.root, 'node_modules/.vitest/vitest')
  const entries = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  const found: Array<{ readonly directory: string; readonly text: string }> = []
  for (const entry of entries) {
    const text = yield* fs.readFileString(path.join(directory, entry, 'dependencies.json')).pipe(Effect.option)
    if (Option.isSome(text)) found.push({ directory: path.join(directory, entry), text: text.value })
  }
  const [record] = found
  if (found.length !== 1 || record === undefined)
    return yield* Effect.die(new Error(`the recording run wrote ${found.length} records under ${directory}, not one`))
  return record
})

/**
 * The record with one row's edge moved: every dependency index that named the module `from` now names `index`, which
 * the module list does not hold. `row` is `config`, `globalSetup`, or a test file's path — the three tables a record's
 * indices live in. Nothing else about the file changes.
 */
const withPointedEdge = (input: { readonly directory: string; readonly text: string; readonly row: string; readonly from: string; readonly index: number }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const stored = decodeRecord(input.text)
    const unit = unitOf(stored)
    const from = (unit.modules ?? []).indexOf(input.from)
    if (from === -1) return yield* Effect.die(new Error(`the recorded fixture has no \`${input.from}\` module`))
    const point = (deps: ReadonlyArray<number>) => deps.map(value => (value === from ? input.index : value))
    const named = input.row === 'config' ? unit.config : input.row === 'globalSetup' ? unit.globalSetup : unit.files[input.row]
    if (named === undefined) return yield* Effect.die(new Error(`the recorded fixture has no \`${input.row}\` row`))
    const row = { ...named, deps: point(named.deps) }
    const corrupted =
      input.row === 'config'
        ? { ...unit, config: row }
        : input.row === 'globalSetup'
          ? { ...unit, globalSetup: row }
          : { ...unit, files: { ...unit.files, [input.row]: row } }
    yield* fs.writeFileString(path.join(input.directory, 'dependencies.json'), encodeRecord({ ...stored, projects: { ...stored.projects, unit: corrupted } }))
  })

/**
 * A record with one dependency index a row cannot carry is a record a crash or a partial write left behind. Read as
 * "this row loaded no such module", it turns every unit whose edge it lost into a file that looks recorded and is never
 * selected — the change touched exactly the edge that was dropped, so the answer must run that unit, not trust the row.
 */
describe('record integrity', () => {
  it.live(
    'drops a record whose file dependency index is not a module, and runs that unit as unrecorded',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* freshRecord
        // `e.test.ts` and `b.test.ts` both load `b.ts`; only one of their records is damaged. `e.test.ts` loses the
        // edge to `b.ts` (an index one and a half modules in, which no module list has), `b.test.ts` keeps it.
        const written = yield* onlyRecord
        yield* withPointedEdge({ directory: written.directory, text: written.text, row: 'e.test.ts', from: 'b.ts', index: 1.5 })
        // A second namespace the cache holds, complete and independent: it answers for `b.test.ts` alone, so the answer
        // cannot be "the whole record is gone" — the valid rows must survive the damaged one.
        const independent = path.join(fixture.root, 'node_modules/.vitest/vitest/independent')
        yield* fs.makeDirectory(independent, { recursive: true })
        yield* fs.writeFileString(
          path.join(independent, 'dependencies.json'),
          encodeRecord({ version: 2, projects: { unit: { modules: ['b.test.ts', 'b.ts'], files: { 'b.test.ts': { deps: [0, 1] } } } } }),
        )
        yield* fixture.next
        yield* fixture.write('b.ts', moduleFile('b', 23))
        expect(yield* selection()).toStrictEqual({
          _tag: 'Selected',
          files: [
            'a.test.ts',
            'b.test.ts',
            'd.test.ts',
            'data.test.ts',
            'e.test.ts',
            'lib.test.ts',
            'manifest-reader.test.ts',
            'notes.test.ts',
            'shots.test.ts',
          ],
          recorded: 1,
          unrecorded: ['a.test.ts', 'd.test.ts', 'data.test.ts', 'e.test.ts', 'lib.test.ts', 'manifest-reader.test.ts', 'notes.test.ts', 'shots.test.ts'],
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )

  it.live(
    'runs the whole project when the only record names a module its list does not have',
    () =>
      Effect.gen(function* () {
        yield* freshRecord
        // `e.test.ts` would still name `b.ts`, so the damaged row alone decides nothing: the record is dropped whole,
        // and a checkout whose only record cannot answer runs everything rather than nothing.
        const written = yield* onlyRecord
        const modules = (unitOf(decodeRecord(written.text)).modules ?? []).length
        yield* withPointedEdge({ directory: written.directory, text: written.text, row: 'b.test.ts', from: 'b.ts', index: modules + 4 })
        yield* fixture.next
        yield* fixture.write('b.ts', moduleFile('b', 29))
        expect(yield* selection()).toStrictEqual({ _tag: 'Full', reason: 'no-record', paths: [] })
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )

  it.live(
    'runs the whole project when a global setup index is negative, because the toolchain inputs it names are incomplete',
    () =>
      Effect.gen(function* () {
        yield* freshRecord
        // The project's global setup decides which files run; a negative index for it means the record cannot name the
        // toolchain, so its rows are not a pass either.
        const written = yield* onlyRecord
        yield* withPointedEdge({ directory: written.directory, text: written.text, row: 'globalSetup', from: 'global-setup.ts', index: -1 })
        yield* fixture.next
        yield* fixture.write('a.ts', moduleFile('a', 31))
        expect(yield* selection()).toStrictEqual({ _tag: 'Full', reason: 'no-record', paths: [] })
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )
})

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
    'a.test.ts': { read: [], listed: ['lib'], probed: [] },
    'b.test.ts': { read: [], listed: [], probed: ['conf/b.json'] },
    'e.test.ts': { read: [], listed: ['.'], probed: [] },
  },
}

/**
 * With a trace, a path no record names is answered by the unit files that read, listed or probed it, and a path nobody
 * traced by the unit files of the workspace package that owns it, named in `fallbacks`: never by the whole project.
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
        yield* fixture.write('pnpm-lock.yaml', workspaceLockfile)
        yield* fixture.write('pnpm-workspace.yaml', workspaceYaml('1.0.0'))
        yield* freshRecord
        yield* fs.writeFileString(path.join(fixture.root, 'node_modules/.vitest/reads.json'), JSON.stringify(traces))
        yield* fixture.next
        yield* fixture.write('data.txt', 'three\n')
        expect(yield* selection()).toStrictEqual({
          _tag: 'Selected',
          files: ['data.test.ts'],
          recorded: 1,
          unrecorded: [],
          added: ['path-readers', 'traced-readers'],
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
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
        expect(yield* selection()).toStrictEqual({
          _tag: 'Selected',
          files: ['a.test.ts', 'b.test.ts', 'e.test.ts'],
          recorded: 3,
          unrecorded: [],
          added: ['path-readers', 'traced-readers'],
        })
        yield* fs.remove(path.join(fixture.root, 'lib/table.json'))
        yield* fs.remove(path.join(fixture.root, 'conf'), { recursive: true })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    "answers an added module with its folder's loaders too: a folder Vite globs is listed in the main process, which no trace sees",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fixture.next
        yield* fixture.write('lib/two.ts', moduleFile('two', 2))
        expect(yield* selection()).toStrictEqual({
          _tag: 'Selected',
          files: ['a.test.ts', 'lib.test.ts'],
          recorded: 2,
          unrecorded: [],
          added: ['folder-loaders', 'traced-readers'],
        })
        yield* fs.remove(path.join(fixture.root, 'lib/two.ts'))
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
        expect(yield* selection()).toStrictEqual({
          _tag: 'Selected',
          files: ['b.test.ts', 'data.test.ts', 'e.test.ts'],
          recorded: 3,
          unrecorded: [],
          added: ['path-readers', 'traced-readers'],
        })
        yield* fixture.write('data.txt', 'three\n')
        yield* fixture.write('b.ts', moduleFile('b', 29))
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )

  it.live(
    'answers a data file nobody traced with the unit files of the package that owns it, and names it in fallbacks',
    () =>
      Effect.gen(function* () {
        yield* fixture.next
        yield* fixture.write('pkg/fixture.txt', 'two\n')
        expect(yield* selection()).toStrictEqual({
          _tag: 'Selected',
          files: ['pkg/p.test.ts'],
          recorded: 1,
          unrecorded: [],
          added: ['path-readers', 'package-fallback'],
          fallbacks: ['pkg/fixture.txt'],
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
        expect(yield* selection()).toStrictEqual({
          _tag: 'Selected',
          files: ['pkg/p.test.ts', 'uses-pkg.test.ts'],
          recorded: 2,
          unrecorded: [],
          added: ['package-consumers'],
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
        expect(yield* selection()).toStrictEqual({ _tag: 'Selected', files: [], recorded: 0, unrecorded: [] })
        yield* fixture.write('pnpm-workspace.yaml', workspaceYaml('1.0.0', ['pkg', 'other']))
        expect(yield* selection(), 'a moved package glob').toStrictEqual({ _tag: 'Full', reason: 'toolchain', paths: ['pnpm-workspace.yaml'] })
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  )
})
