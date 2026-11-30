import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runChild } from '@maocode/kernel-test/child'
import { Effect, FileSystem, Path } from 'effect'

const root = new URL('../../../', import.meta.url)

/**
 * From a source checkout Node strips TypeScript (amaro, wasm) and compiles every module on every run, which is what most
 * of a `mao` start in this repository spends: `--help` 1 066 ms profiled cold, `threads list` 678 ms of strip. Node's
 * module compile cache removes the strip and most of the compile, keyed by content hash, so an edited file recompiles.
 *
 * A source run enables it (`main.ts`, before it loads any chunk); the shipped bundle keeps its opt-in decision
 * (`bench/perf-2026-11-27.md` "What did not ship" §1), so no shipped behavior changes: the third case proves a stamped
 * build creates no directory. The first-ever run is unchanged, because it writes the cache it will read.
 */
describe('a source checkout’s compile cache', () => {
  it.live(
    'a source run fills <home>/cache/node-compile and names it in the boot trace, and a stamped build fills nothing',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* path.fromFileUrl(root)
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-compile-cache-' })
          const main = path.join(project, 'apps/cli/src/main.ts')
          // A run of this repository's entry, on its own installation: the cache decides on `MAO_BUILD_ID` and nothing
          // else, and the variables a runner may already carry (`NODE_COMPILE_CACHE` a CI job set, `NODE_DISABLE_COMPILE_CACHE`)
          // would hide what this test measures.
          const env = (home: string) => ({
            MAOCODE_HOME: home,
            MAOCODE_SHARED_SERVER: 'off',
            NODE_COMPILE_CACHE: '',
            NODE_DISABLE_COMPILE_CACHE: '',
          })
          const work = path.join(scratch, 'project')
          yield* fs.makeDirectory(work, { recursive: true })
          const run = (
            args: ReadonlyArray<string>,
            options: { readonly home: string; readonly env?: Record<string, string>; readonly wrapper?: string },
          ) =>
            runChild({
              command: 'node',
              args: options.wrapper === undefined ? [main, ...args] : [options.wrapper, ...args],
              cwd: work,
              env: { ...env(options.home), ...options.env },
            })

          // 1. A source run fills the cache under the installation it ran on.
          const home = path.join(scratch, 'home')
          yield* fs.makeDirectory(home)
          const cache = path.join(home, 'cache', 'node-compile')
          const help = yield* run(['--help'], { home })
          assert.strictEqual(help.exitCode, 0, help.stderr)
          assert.include(help.stdout, 'mao help <group>', 'the run answered its help, so it loaded the CLI’s modules')
          assert.isTrue(yield* fs.exists(cache), `a source run wrote no compile cache at ${cache}`)
          // Node stores one directory per runtime and ABI under the configured one, and the cache files inside it: a
          // directory with no entry in it would cache nothing.
          const versions = yield* fs.readDirectory(cache)
          assert.isNotEmpty(versions, 'the compile cache directory holds no per-runtime directory')
          const entries = yield* Effect.forEach(versions, version => fs.readDirectory(path.join(cache, version)))
          assert.isNotEmpty(
            entries.flat(),
            `the compile cache holds no entry (${versions.join(', ')}): Node wrote nothing, so the next run strips again`,
          )

          // 2. The boot trace names the directory the run enabled, so a startup number says which cache it read.
          const traced = yield* run(['--help'], { home, env: { MAOCODE_BOOT_TRACE: '1' } })
          assert.strictEqual(traced.exitCode, 0, traced.stderr)
          assert.include(traced.stderr, 'mao boot phases', 'the trace still prints its own table')
          const row = traced.stderr.split('\n').find(line => line.includes('compile cache')) ?? ''
          assert.include(row, 'compile cache', 'the boot trace has no compile cache row')
          assert.include(row, cache, `the compile cache row does not name ${cache}: ${row}`)
          assert.notInclude(traced.stdout, 'compile cache', 'the trace never reaches stdout')

          // 3. A stamped build (what `apps/cli/build.ts` writes into `mao.mjs`) enables nothing: the bundle's decision is
          // unchanged. The wrapper is the build's one observable effect, so this needs no four-second build.
          const bundled = path.join(scratch, 'bundled.mjs')
          yield* fs.writeFileString(
            bundled,
            [
              '// The stamp `apps/cli/build.ts` defines into the bundle, then the entry with its own arguments.',
              "globalThis.MAO_BUILD_ID = 'compile-cache-test'",
              '// Drop this wrapper from argv, so the entry reads the arguments the run was given and not this file.',
              'process.argv.splice(1, 1)',
              'await import(process.argv[1])',
              '',
            ].join('\n'),
          )
          const bundledHome = path.join(scratch, 'bundled-home')
          yield* fs.makeDirectory(bundledHome)
          const stamped = yield* run(['--help'], { home: bundledHome, wrapper: bundled, env: { MAOCODE_BOOT_TRACE: '1' } })
          assert.strictEqual(stamped.exitCode, 0, stamped.stderr)
          assert.include(stamped.stdout, 'mao help <group>', 'the wrapper ran the entry')
          assert.isFalse(
            yield* fs.exists(path.join(bundledHome, 'cache', 'node-compile')),
            'a stamped build wrote a compile cache: the bundle’s opt-in decision changed',
          )
          assert.notInclude(stamped.stderr, 'compile cache', 'a stamped build traced a compile cache row')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // Two source runs of the whole CLI and one stamped run of it.
    120_000,
  )
})
