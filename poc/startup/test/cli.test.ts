import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, makeKernel } from '@maocode/kernel'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { build } from 'rolldown'
import { runCommand, UsageError } from '../src/commands.ts'
import { nodeSqlite } from '../src/sqlite-node.ts'
import { makeThreadsPlugin } from '../src/threads-plugin.ts'

const freshHome = FileSystem.FileSystem.use(fs => fs.makeTempDirectoryScoped({ prefix: 'mao-test-' }))

const runIn = (home: string) => (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const path = yield* Path.Path
      const kernel = yield* makeKernel([makeThreadsPlugin({ databasePath: path.join(home, 'threads.db'), sqlite: nodeSqlite })])
      return yield* Effect.provideService(runCommand(args), Kernel, kernel)
    }),
  )

const runNode = Effect.fn('node run')(function* (options: { readonly args: ReadonlyArray<string>; readonly home: string }) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(ChildProcess.make('node', [...options.args], { env: { MAO_HOME: options.home }, extendEnv: true }))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )
      return { stdout, stderr, exitCode }
    }),
  )
})

describe.concurrent('mao CLI', () => {
  it.live('`ops` lists the operations registered by plugins', () =>
    Effect.gen(function* () {
      const lines = yield* runIn(yield* freshHome)(['ops'])
      assert.deepStrictEqual(
        lines.map(line => line.split('\t')[0]),
        ['threads.list', 'threads.create'],
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('`op run` decodes input with the operation schema and persists across kernels', () =>
    Effect.gen(function* () {
      const run = runIn(yield* freshHome)
      const [created] = yield* run(['op', 'run', 'threads.create', '{"title":"first"}'])
      assert.include(created, '"title":"first"')
      const listed = yield* run(['threads', 'list'])
      assert.strictEqual(listed.length, 1)
      assert.isTrue(listed[0]?.endsWith('\tfirst'))
      const limited = yield* run(['op', 'run', 'threads.list', '{"limit":0}'])
      assert.deepStrictEqual(limited, ['[]'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('invalid input and unknown operations fail with a recovery hint', () =>
    Effect.gen(function* () {
      const run = runIn(yield* freshHome)
      const invalid = yield* Effect.flip(run(['op', 'run', 'threads.create', '{"title":3}']))
      assert.instanceOf(invalid, UsageError)
      assert.include(invalid.message, 'Expected string')
      const unknown = yield* Effect.flip(run(['op', 'run', 'threads.delete']))
      assert.instanceOf(unknown, UsageError)
      assert.include(unknown.hint, 'mao ops')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('the minified rolldown bundle behaves like the sources', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const out = path.join(yield* freshHome, 'mao.mjs')
      yield* Effect.promise(() =>
        build({
          input: path.join(import.meta.dirname, '../src/cli.ts'),
          platform: 'node',
          logLevel: 'silent',
          output: { file: out, format: 'esm', minify: true, codeSplitting: false },
        }),
      )
      const home = yield* freshHome
      // Independent spawns run together; the sources side runs in-process, since only the bundle needs its own process.
      const [created, failed] = yield* Effect.all(
        [runNode({ args: [out, 'op', 'run', 'threads.create', '{"title":"bundled"}'], home }), runNode({ args: [out, 'nope'], home: yield* freshHome })],
        { concurrency: 'unbounded' },
      )
      assert.strictEqual(created.exitCode, 0, created.stderr)
      assert.strictEqual(failed.exitCode, 1)
      assert.include(failed.stderr, 'hint: usage')
      assert.notInclude(failed.stderr, 'ExperimentalWarning')
      const [fromBundle, fromSources] = yield* Effect.all([runNode({ args: [out, 'threads', 'list'], home }), runIn(home)(['threads', 'list'])], {
        concurrency: 'unbounded',
      })
      assert.strictEqual(fromBundle.stdout, `${fromSources.join('\n')}\n`)
      assert.include(fromBundle.stdout, 'bundled')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
