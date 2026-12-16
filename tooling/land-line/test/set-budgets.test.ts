import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `set-budgets.ts` parity against the shell's rules: a budget within 60 B of its measurement moves to the next hundred
 * above it (as a `Budget-Raise:` trailer), a measurement at exactly `old - 60` leaves it alone, and each file keeps
 * the shell's underscore formatting. Fake `node` and `pnpm` answer the four measurements without building anything.
 */
const timeout = 60_000

const exec = (input: { readonly command: string; readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, env: input.env, extendEnv: true }))
      const [exitCode, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )

      return { exitCode: Number(exitCode), stdout, stderr }
    }),
  )

const files = {
  web: 'apps/web/src/bundle-size.ts',
  dock: 'plugins/docklayout/test/bundle-size.ts',
  thin: 'apps/cli/test/thin-import-graph.test.ts',
  sdk: 'packages/sdk/test/browser-bundle-size.test.ts',
}

const fakeNode = (measurements: { readonly web: string; readonly dock: string }) => `#!/usr/bin/env bash
case "$1" in
  apps/web/src/bundle-size.ts) printf '%s\\n' '${measurements.web}' ;;
  plugins/docklayout/test/print-bundle-size.ts) printf '%s\\n' '${measurements.dock}' ;;
esac
`

const fakePnpm = (measurements: { readonly thin: string; readonly sdk: string }) => `#!/usr/bin/env bash
case "$*" in
  *thin-import-graph.test.ts*) echo '${measurements.thin}' >&2; exit 1 ;;
  *browser-bundle-size.test.ts*) echo '${measurements.sdk}' >&2; exit 1 ;;
  *oxfmt*) exit 0 ;;
esac
`

const fixture = (input: {
  readonly measurements: { readonly web: string; readonly dock: string; readonly thin: string; readonly sdk: string }
  readonly budgets?: {
    readonly entry: string
    readonly initial: string
    readonly dock: string
    readonly thin: string
    readonly sdk: string
  }
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-set-budgets-' })
    const budgets = input.budgets ?? {
      entry: '85_300',
      initial: '390_600',
      dock: '39_500',
      thin: '731_200',
      sdk: '80_150',
    }
    yield* fs.makeDirectory(path.join(root, 'apps/web/src'), { recursive: true })
    yield* fs.makeDirectory(path.join(root, 'plugins/docklayout/test'), { recursive: true })
    yield* fs.makeDirectory(path.join(root, 'apps/cli/test'), { recursive: true })
    yield* fs.makeDirectory(path.join(root, 'packages/sdk/test'), { recursive: true })
    yield* fs.writeFileString(
      path.join(root, files.web),
      `export const webBudgets = {\n  entryGzipBytes: ${budgets.entry},\n  initialGzipBytes: ${budgets.initial},\n} as const\n`,
    )
    yield* fs.writeFileString(path.join(root, files.dock), `export const layoutBudgets = { eagerGzipBytes: ${budgets.dock} } as const\n`)
    yield* fs.writeFileString(path.join(root, files.thin), `const budgetBytes = ${budgets.thin}\n`)
    yield* fs.writeFileString(path.join(root, files.sdk), `const budgetGzipBytes = ${budgets.sdk}\n`)
    const bin = path.join(root, 'bin')
    yield* fs.makeDirectory(bin, { recursive: true })
    yield* fs.writeFileString(path.join(bin, 'node'), fakeNode(input.measurements))
    yield* fs.chmod(path.join(bin, 'node'), 0o755)
    yield* fs.writeFileString(path.join(bin, 'pnpm'), fakePnpm(input.measurements))
    yield* fs.chmod(path.join(bin, 'pnpm'), 0o755)
    const script = path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)), 'tooling/land-line/set-budgets.ts')
    const result = yield* exec({
      command: process.execPath,
      args: [script],
      cwd: root,
      env: { PATH: `${bin}:${process.env.PATH ?? ''}` },
    })
    const read = (file: string) => fs.readFileString(path.join(root, file))

    return { result, read }
  })

describe('set-budgets.ts', () => {
  it.effect(
    'raises each budget within 60 B to the next hundred and prints one trailer per move',
    () =>
      Effect.gen(function* () {
        const { result, read } = yield* fixture({
          measurements: {
            web: 'entry 90090 B gz (budget 85300) · initial 400550 B gz (budget 390600) · all 500000 B gz',
            dock: 'eager, gzipped together: 40100 B',
            thin: 'AssertionError: thin is 735000 B minified, over its 731200 B budget',
            sdk: 'AssertionError: the client is 81000 B gzip, over its 80150 B budget',
          },
        })
        assert.strictEqual(result.exitCode, 0, result.stderr)
        assert.strictEqual(
          result.stdout,
          [
            'Budget-Raise: web entry B gz 85300 → 90200 (measured 90090 on the integrated tree)',
            'Budget-Raise: web initial B gz 390600 → 400700 (measured 400550 on the integrated tree)',
            'Budget-Raise: docklayout eager B gz 39500 → 40300 (measured 40100 on the integrated tree)',
            'Budget-Raise: thin TUI import graph B 731200 → 735200 (measured 735000 on the integrated tree)',
            'Budget-Raise: SDK client B gz 80150 → 81200 (measured 81000 on the integrated tree)',
            '',
          ].join('\n'),
        )
        assert.strictEqual(result.stderr, 'web entry 90090 B gz (budget 85300) · initial 400550 B gz (budget 390600) · all 500000 B gz\n')
        assert.include(yield* read(files.web), 'entryGzipBytes: 90_200')
        assert.include(yield* read(files.web), 'initialGzipBytes: 400_700')
        assert.include(yield* read(files.dock), 'eagerGzipBytes: 40_300')
        assert.include(yield* read(files.thin), 'const budgetBytes = 735_200')
        assert.include(yield* read(files.sdk), 'const budgetGzipBytes = 81_200')
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.effect(
    'leaves a budget alone at exactly 60 B below its old value and prints nothing',
    () =>
      Effect.gen(function* () {
        const { result, read } = yield* fixture({
          measurements: {
            web: 'entry 85240 B gz (budget 85300) · initial 390540 B gz (budget 390600) · all 500000 B gz',
            dock: 'eager, gzipped together: 39440 B',
            thin: 'AssertionError: thin is 731140 B minified, over its 731200 B budget',
            sdk: 'AssertionError: the client is 80090 B gzip, over its 80150 B budget',
          },
        })
        assert.strictEqual(result.exitCode, 0, result.stderr)
        assert.strictEqual(result.stdout, '')
        assert.strictEqual(result.stderr, 'web entry 85240 B gz (budget 85300) · initial 390540 B gz (budget 390600) · all 500000 B gz\n')
        assert.include(yield* read(files.web), 'entryGzipBytes: 85_300')
        assert.include(yield* read(files.dock), 'eagerGzipBytes: 39_500')
        assert.include(yield* read(files.thin), 'const budgetBytes = 731_200')
        assert.include(yield* read(files.sdk), 'const budgetGzipBytes = 80_150')
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )
})
