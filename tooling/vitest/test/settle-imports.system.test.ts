import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `settle-imports.ts` in real Vitest runs of planted files whose workers keep their modules, as the unit project's do.
 *
 * One child Vitest run per case: 60 s leaves room on a loaded machine, a healthy run takes about 2 s.
 */
const timeout = 60_000

/**
 * Files run by name. The server answers a `late-<ms>-*` module that long after it is asked. The delays only make the leak
 * happen without the wait; no assertion depends on them. The first test ends once `page.ts` has begun to run, and leaves:
 * - `page.ts` → `late-300-value.ts` → `late-600-source.ts`
 * - `late-500-other.ts`
 *
 * Vitest waits once for the loads asked for when the file ends (300 and 500 ms) and then rejects those still open: the
 * source, asked for in between. The page had begun, so the worker keeps it as failed. One late module alone is not enough:
 * it arrives in time. The module cache on disk is off: a second run would find every module there, on time.
 *
 * Two workers, because one alone gets every file in a single task and closes its channel only after the last. `b-holds`
 * keeps the second worker until `c-needs` has started, so `c-needs` runs in the worker `a-leaves` just left.
 */
const config = (setup: string) =>
  [
    "import { BaseSequencer } from 'vitest/node'",
    'class ByName extends BaseSequencer {',
    '  async sort(files) { return [...files].sort((a, b) => a.moduleId.localeCompare(b.moduleId)) }',
    '}',
    "const late = { name: 'late', async load(id) {",
    '  const wait = /\\/late-(\\d+)-/.exec(id)',
    '  if (wait) await new Promise(resolve => setTimeout(resolve, Number(wait[1])))',
    '} }',
    'export default {',
    '  plugins: [late],',
    `  test: { include: ['*.test.ts'], fsModuleCache: false, isolate: false, pool: 'threads', maxWorkers: 2, hookTimeout: 2000, sequence: { sequencer: ByName }, setupFiles: [${JSON.stringify(setup)}] },`,
    '}',
    '',
  ].join('\n')

const run = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const install = path.resolve(import.meta.dirname, '../../..')
    const root = yield* fs.makeTempDirectoryScoped({ directory: path.join(install, 'node_modules'), prefix: '.settle-fixture-' })
    yield* fs.writeFileString(path.join(root, 'vitest.config.ts'), config(path.join(install, 'tooling/vitest/settle-imports.ts')))
    for (const [name, text] of Object.entries(files)) yield* fs.writeFileString(path.join(root, name), text)
    const child = yield* spawner.spawn(
      ChildProcess.make('node', [path.join(install, 'node_modules/vitest/vitest.mjs'), 'run', '--root', root, '--no-color'], {
        cwd: root,
        env: { NO_COLOR: '1', CI: '1' },
        extendEnv: true,
        stdin: 'ignore',
      }),
    )
    const [code, output] = yield* Effect.all([child.exitCode, Stream.mkString(Stream.decodeText(child.all))], { concurrency: 'unbounded' })

    return { code: Number(code), output }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const leaves = [
  "import { test } from 'vitest'",
  "test('ends before its import', async () => {",
  '  const begun = new Promise(resolve => { globalThis.pageBegan = resolve })',
  "  void import('./page.ts')",
  "  void import('./late-500-other.ts')",
  '  await begun',
  '})',
  '',
].join('\n')

const holds = [
  "import { test } from 'vitest'",
  "const fs = process.getBuiltinModule('fs')",
  "test('holds the other worker', async () => {",
  "  while (!fs.existsSync('c-started')) await new Promise(resolve => setTimeout(resolve, 20))",
  '})',
  '',
].join('\n')

const needs = [
  "import { expect, test } from 'vitest'",
  "const fs = process.getBuiltinModule('fs')",
  "test('needs the same page', async () => {",
  "  fs.writeFileSync('c-started', '')",
  "  expect((await import('./page.ts')).value).toBe(1)",
  '})',
  '',
].join('\n')

describe('settle imports', () => {
  it.effect(
    'an import still loading when its test ends does not fail the next file of the worker',
    () =>
      Effect.gen(function* () {
        const { code, output } = yield* run({
          'a-leaves.test.ts': leaves,
          'began.ts': 'globalThis.pageBegan?.()\n',
          'late-500-other.ts': 'export {}\n',
          'b-holds.test.ts': holds,
          'c-needs.test.ts': needs,
          'page.ts': "import './began.ts'\nexport { value } from './late-300-value.ts'\n",
          'late-300-value.ts': "export { value } from './late-600-source.ts'\n",
          'late-600-source.ts': 'export const value = 1\n',
        })
        assert.strictEqual(code, 0, output)
        assert.include(output, '3 passed')
        assert.notInclude(output, 'EnvironmentTeardownError')
      }),
    timeout,
  )

  it.effect(
    'an import that throws after its test ended is still reported, and the run is red',
    () =>
      Effect.gen(function* () {
        const { code, output } = yield* run({
          'a-leaves.test.ts': leaves,
          'began.ts': 'globalThis.pageBegan?.()\n',
          'late-500-other.ts': 'export {}\n',
          'page.ts': "import './began.ts'\nimport './late-300-value.ts'\n",
          'late-300-value.ts': "import './late-600-source.ts'\n",
          'late-600-source.ts': "throw new Error('planted: this module is broken')\n",
        })
        assert.notStrictEqual(code, 0, output)
        assert.include(output, 'planted: this module is broken')
        assert.notInclude(output, 'EnvironmentTeardownError')
      }),
    timeout,
  )
})
