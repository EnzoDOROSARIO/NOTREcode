import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Path, Ref, Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * A run's temporary root goes with the run: real vitest runs with the leak check's setup, each on a scratch temporary
 * directory of its own. Only a real run shows it, because the root is made and removed in vitest's main process, and a
 * killed one runs no teardown at all.
 */

/** Four short vitest starts at most in one case, about 2 s each on an idle host. */
const timeout = 60_000

const repoRoot = (path: Path.Path) => path.resolve(import.meta.dirname, '../../..')

/** Leaves a directory in the run's temporary directory, as a browser or a library does. */
const leave = (prefix: string) => `await leave('${prefix}')`
const head = [
  "import * as NodeServices from '@effect/platform-node/NodeServices'",
  "import { Effect, FileSystem } from 'effect'",
  'const leave = prefix => Effect.runPromise(Effect.gen(function* () {',
  '  const fs = yield* FileSystem.FileSystem',
  "  yield* fs.writeFileString(`${yield* fs.makeTempDirectory({ prefix })}/file`, 'left')",
  '}).pipe(Effect.provide(NodeServices.layer)))',
]
const files = {
  // Names no harness makes, so the check never speaks of them: what real runs leave.
  'green.test.mjs': [...head, `test('green', async () => { ${leave('playwright-artifacts-')} })`],
  'red.test.mjs': [...head, `test('red', async () => { ${leave('playwright-artifacts-')}; expect(1).toBe(2) })`],
  // The prefix is this file's own, so the report has a test to name.
  'leaking.test.mjs': [...head, `test('leaks a home', async () => { ${leave('notrecode-run-root-leak-')} })`],
  // Without a home in its arguments, deaf to SIGTERM and with its parent gone: what the report cannot see.
  'lingering.test.mjs': [
    ...head,
    "import { ChildProcess, ChildProcessSpawner } from 'effect/process'",
    "test('leaves a child', async () => {",
    '  const pid = await Effect.runPromise(Effect.gen(function* () {',
    '    const cwd = yield* (yield* FileSystem.FileSystem).makeTempDirectory()',
    '    const script = \'trap "" TERM; while :; do sleep 1; done >/dev/null 2>&1 & echo $!\'',
    "    return yield* (yield* ChildProcessSpawner.ChildProcessSpawner).string(ChildProcess.make('sh', ['-c', script], { cwd, stdin: 'ignore' }))",
    '  }).pipe(Effect.provide(NodeServices.layer)))',
    '  console.log(`LINGERS ${pid.trim()} WAITING`)',
    "  if (process.env.HOLD === '1') await new Promise(() => {})",
    '}, 60_000)',
  ],
  'waiting.test.mjs': [
    ...head,
    `test('waits', async () => { ${leave('playwright-artifacts-')}; console.log('WAITING'); await new Promise(() => {}) }, 60_000)`,
  ],
}
export const leakPrefix = { prefix: 'notrecode-run-root-leak-' }

/** A setup that makes a folder for its project and removes it at the project's teardown, as `served-bundle-global.ts` does. */
const sharedSetup = [
  "import * as NodeServices from '@effect/platform-node/NodeServices'",
  "import { Effect, FileSystem } from 'effect'",
  'const run = use => Effect.runPromise(Effect.flatMap(FileSystem.FileSystem, use).pipe(Effect.provide(NodeServices.layer)))',
  'export const setup = async () => {',
  "  const folder = await run(fs => fs.makeTempDirectory({ prefix: 'notrecode-run-root-leak-' }))",
  "  console.log('MADE')",
  "  return async () => { await run(fs => fs.remove(folder, { recursive: true })); console.log('REMOVED') }",
  '}',
]

const project = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const install = repoRoot(path)
  const root = yield* fs.makeTempDirectoryScoped({ directory: path.join(install, 'node_modules'), prefix: '.run-root-fixture-' })
  const temporary = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-run-roots-' }))
  const setup = path.join(install, 'tooling/test-leaks/global.ts')
  const config = path.join(root, 'vitest.config.mjs')
  yield* fs.writeFileString(
    config,
    `export default { test: { globals: true, include: ['*.test.mjs'], pool: 'threads', globalSetup: [${JSON.stringify(setup)}] } }\n`,
  )
  // `early` is last in the config, so it is torn down first. Vitest sets projects up in the order their file searches
  // finish; the sequencer's `shard`, the one hook before that, makes `early` the first every time.
  const projects = path.join(root, 'projects.config.mjs')
  const shared = path.join(root, 'shared-setup.mjs')
  const early = { extends: true, test: { name: 'early', include: ['green.test.mjs', 'leaking.test.mjs'], globalSetup: [setup] } }
  const late = { extends: true, test: { name: 'late', include: ['late.test.mjs'], globalSetup: [setup, shared] } }
  yield* fs.writeFileString(shared, `${sharedSetup.join('\n')}\n`)
  yield* fs.writeFileString(path.join(root, 'late.test.mjs'), "test('late', () => {})\n")
  yield* fs.writeFileString(
    projects,
    [
      'const byProject = files => [...files].sort((one, other) => one.project.name.localeCompare(other.project.name))',
      'class ByProject { shard(files) { return byProject(files) } sort(files) { return byProject(files) } }',
      `const projects = ${JSON.stringify([late, early])}`,
      "export default { test: { globals: true, pool: 'threads', sequence: { sequencer: ByProject }, projects } }",
      '',
    ].join('\n'),
  )
  yield* Effect.forEach(Object.entries(files), ([name, lines]) => fs.writeFileString(path.join(root, name), `${lines.join('\n')}\n`))

  const start = (file: string, env: Record<string, string> = {}, use = config) =>
    spawner.spawn(
      ChildProcess.make(
        'node',
        [path.join(install, 'node_modules/vitest/vitest.mjs'), 'run', '--root', root, '--config', use, ...file.split(' '), '--disable-console-intercept'],
        {
          cwd: root,
          env: { NO_COLOR: '1', CI: '1', TMPDIR: temporary, NOTRECODE_TEST_KEEP_TMP: '', ...env },
          extendEnv: true,
          stdin: 'ignore',
        },
      ),
    )
  /** One run to its end. */
  const run = (file: string, env?: Record<string, string>, use?: string) =>
    Effect.gen(function* () {
      const child = yield* start(file, env, use)
      const [code, output] = yield* Effect.all([child.exitCode, Stream.mkString(Stream.decodeText(child.all))], { concurrency: 'unbounded' })

      return { code: Number(code), output }
    }).pipe(Effect.scoped)
  /** A run ended by `signal` while its test is going. */
  const cut = (signal: 'SIGTERM' | 'SIGKILL', file = 'waiting.test.mjs', said: (line: string) => Effect.Effect<void> = () => Effect.void) =>
    Effect.gen(function* () {
      const child = yield* start(file, { HOLD: '1' })
      yield* Stream.decodeText(child.all).pipe(
        Stream.splitLines,
        Stream.takeUntil(line => line.includes('WAITING')),
        Stream.runForEach(said),
      )
      const during = yield* fs.readDirectory(temporary)
      yield* child.kill({ killSignal: signal }).pipe(Effect.ignore)
      yield* Effect.exit(child.exitCode)

      return during
    }).pipe(Effect.scoped)
  const left = Effect.map(fs.readDirectory(temporary), names => [...names].sort())
  return { temporary, projects, run, cut, left }
})

describe('a test run’s temporary root goes with the run', () => {
  it.live(
    'when it ends green, when it ends red, and when a signal cuts it',
    () =>
      Effect.gen(function* () {
        const { run, cut, left } = yield* project
        const green = yield* run('green.test.mjs')
        assert.strictEqual(green.code, 0, green.output)
        assert.deepStrictEqual(yield* left, [], 'a green run leaves nothing')

        const red = yield* run('red.test.mjs')
        assert.strictEqual(red.code, 1, red.output)
        assert.deepStrictEqual(yield* left, [], 'a red run leaves nothing')

        assert.strictEqual((yield* cut('SIGTERM')).length, 1, 'the run had a root while its test ran')
        assert.deepStrictEqual(yield* left, [], 'a stopped run leaves nothing')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'and the report still names the test that left a home behind',
    () =>
      Effect.gen(function* () {
        const { run, left } = yield* project
        const leaking = yield* run('leaking.test.mjs')
        assert.notStrictEqual(leaking.code, 0, 'a leaked home fails the run')
        assert.match(leaking.output, /notrecode-run-root-leak-\w+\n\s+holds file\n\s+made by tooling\/test-leaks\/test\/run-root-removal\.system\.test\.ts/u)
        assert.deepStrictEqual(yield* left, [])

        yield* run('leaking.test.mjs', { NOTRECODE_TEST_KEEP_TMP: '1' })
        assert.strictEqual((yield* left).length, 1, 'the root stays when asked')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'and a folder one project still uses is no leak of a project torn down before it, while a real leak still is',
    () =>
      Effect.gen(function* () {
        const { projects, run, left } = yield* project
        const green = yield* run('green.test.mjs late.test.mjs --shard=1/1', {}, projects)
        assert.match(green.output, /MADE[\s\S]*REMOVED/u)
        assert.strictEqual(green.code, 0, green.output)
        assert.deepStrictEqual(yield* left, [])

        const leaking = yield* run('leaking.test.mjs late.test.mjs --shard=1/1', {}, projects)
        assert.notStrictEqual(leaking.code, 0, 'a leaked home fails the run')
        assert.match(leaking.output, /1 test temporary home\(s\) survived/u)
        assert.match(leaking.output, /notrecode-run-root-leak-\w+\n\s+holds file/u)
        assert.deepStrictEqual(yield* left, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'a later run removes what a killed one left once it is old, and never a root in use or one nobody signed',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { temporary, run, cut, left } = yield* project
        const [killed = ''] = yield* cut('SIGKILL')
        assert.deepStrictEqual(yield* left, [killed], 'a killed run cannot remove its root')

        yield* run('green.test.mjs')
        assert.deepStrictEqual(yield* left, [killed], 'its owner is gone, but it is too young to take')

        const longAgo = new Date('2026-01-01T00:00:00Z')
        const owner = path.join(temporary, killed, '.run-owner')
        const [deadPid = '', namespace = ''] = (yield* fs.readFileString(owner)).split('\n')
        const root = Effect.fn(function* (name: string, signed: string | undefined) {
          yield* fs.makeDirectory(path.join(temporary, name, 'node-compile-cache'), { recursive: true })
          if (signed === undefined) return yield* fs.utimes(path.join(temporary, name), longAgo, longAgo)
          yield* fs.writeFileString(path.join(temporary, name, '.run-owner'), signed)
          yield* fs.utimes(path.join(temporary, name, '.run-owner'), longAgo, longAgo)
        })
        yield* fs.utimes(owner, longAgo, longAgo)
        yield* root('mtr-in-use', `${process.pid}\n${namespace}\n`)
        yield* root('mtr-sandbox', `${deadPid}\npid:[1]\n`)
        yield* root('mtr-unsigned', undefined)
        yield* root('someone-else', `${deadPid}\n${namespace}\n`)

        yield* run('green.test.mjs')
        assert.deepStrictEqual(yield* left, ['mtr-in-use', 'mtr-sandbox', 'mtr-unsigned', 'someone-else'])
        assert.isTrue(yield* fs.exists(path.join(temporary, 'mtr-in-use', 'node-compile-cache')))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'and a process still working in it ends with the run: green, stopped by a signal, or killed and found by a later run',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const { temporary, run, cut } = yield* project
        const lingering = yield* Ref.make(0)
        const note = (text: string) => {
          const pid = Number(/LINGERS (\d+)/u.exec(text)?.[1] ?? 0)

          return pid > 0
            ? Effect.andThen(
                Ref.set(lingering, pid),
                Effect.addFinalizer(() => Effect.ignore(host.signal({ pid, signal: 'SIGKILL' }))),
              )
            : Effect.void
        }
        const scope = yield* Effect.scope
        const noted = (text: string) => Effect.provideService(note(text), Scope.Scope, scope)
        const lives = Effect.flatMap(Ref.get(lingering), pid => host.isAlive(pid))

        const green = yield* run('lingering.test.mjs')
        yield* noted(green.output)
        assert.strictEqual(green.code, 0, green.output)
        assert.isAbove(yield* Ref.get(lingering), 0, green.output)
        assert.isFalse(yield* lives, 'a finished run leaves no process in its folder')
        assert.match(green.output, /ended \d+ process\(es\) this run left working in its own temporary folder: .*sh \(\d+\) in [\w-]+/u)

        yield* cut('SIGTERM', 'lingering.test.mjs', noted)
        assert.isFalse(yield* lives, 'a stopped run leaves none')

        const [killed = ''] = yield* cut('SIGKILL', 'lingering.test.mjs', noted)
        assert.isTrue(yield* lives, 'a killed run cannot end it')
        const longAgo = new Date('2026-01-01T00:00:00Z')
        yield* fs.utimes(path.join(temporary, killed, '.run-owner'), longAgo, longAgo)
        yield* run('green.test.mjs')
        assert.isFalse(yield* lives, 'the next run that removes the folder ends it')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    timeout,
  )
})
