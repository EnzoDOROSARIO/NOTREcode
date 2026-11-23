import { assert, describe, it } from '@effect/vitest'
import { Kernel, makeKernel } from '@maocode/kernel'
import { Effect } from 'effect'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'rolldown'
import { runCommand, UsageError } from '../src/commands.ts'
import { makeThreadsPlugin } from '../src/threads-plugin.ts'

const cliEntry = join(import.meta.dirname, '../src/cli.ts')
const freshHome = () => mkdtempSync(join(tmpdir(), 'mao-test-'))

const runIn = (home: string) => (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeThreadsPlugin({ databasePath: join(home, 'threads.db') })])
      return yield* Effect.provideService(runCommand(args), Kernel, kernel)
    }),
  )

describe('mao CLI', () => {
  it.live('`ops` lists the operations registered by plugins', () =>
    Effect.gen(function* () {
      const lines = yield* runIn(freshHome())(['ops'])
      assert.deepStrictEqual(
        lines.map(line => line.split('\t')[0]),
        ['threads.list', 'threads.create'],
      )
    }),
  )

  it.live('`op run` decodes input with the operation schema and persists across kernels', () =>
    Effect.gen(function* () {
      const run = runIn(freshHome())
      const [created] = yield* run(['op', 'run', 'threads.create', '{"title":"first"}'])
      assert.include(created, '"title":"first"')
      const listed = yield* run(['threads', 'list'])
      assert.strictEqual(listed.length, 1)
      assert.isTrue(listed[0]?.endsWith('\tfirst'))
      const limited = yield* run(['op', 'run', 'threads.list', '{"limit":0}'])
      assert.deepStrictEqual(limited, ['[]'])
    }),
  )

  it.live('invalid input and unknown operations fail with a recovery hint', () =>
    Effect.gen(function* () {
      const run = runIn(freshHome())
      const invalid = yield* Effect.flip(run(['op', 'run', 'threads.create', '{"title":3}']))
      assert.instanceOf(invalid, UsageError)
      assert.include(invalid.message, 'Expected string')
      const unknown = yield* Effect.flip(run(['op', 'run', 'threads.delete']))
      assert.instanceOf(unknown, UsageError)
      assert.include(unknown.hint, 'mao ops')
    }),
  )

  it.live('the minified rolldown bundle behaves like the sources', () =>
    Effect.gen(function* () {
      const out = join(freshHome(), 'mao.mjs')
      yield* Effect.promise(() =>
        build({ input: cliEntry, platform: 'node', logLevel: 'silent', output: { file: out, format: 'esm', minify: true, codeSplitting: false } }),
      )
      const home = freshHome()
      const env = { ...process.env, MAO_HOME: home }
      execFileSync('node', [out, 'op', 'run', 'threads.create', '{"title":"bundled"}'], { env })
      const fromSources = execFileSync('node', [cliEntry, 'threads', 'list'], { env, encoding: 'utf8' })
      const fromBundle = execFileSync('node', [out, 'threads', 'list'], { env, encoding: 'utf8' })
      assert.strictEqual(fromBundle, fromSources)
      assert.include(fromBundle, 'bundled')
      const failed = spawnSync('node', [out, 'nope'], { env, encoding: 'utf8' })
      assert.strictEqual(failed.status, 1)
      assert.include(failed.stderr, 'hint: usage')
      assert.notInclude(failed.stderr, 'ExperimentalWarning')
    }),
  )
})
