import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runChild } from '@maocode/kernel-test/child'
import { Effect, FileSystem, Path } from 'effect'

const root = new URL('../../../', import.meta.url)

/**
 * From a source checkout Node strips TypeScript (amaro, wasm) and compiles every module on every run, which is most of
 * what a `mao` start spends there: 678 ms of strip in a `threads list`, 1 180 ms in a `mao tui`. Node's module compile
 * cache keeps the compiled bytes on disk keyed by each file's content hash, so it drops the strip and most of the compile
 * and an edited file recompiles.
 *
 * A source run enables it (`main.ts`, before it loads any chunk). The shipped bundle keeps its opt-in decision
 * (`bench/perf-2026-11-27.md` "What did not ship" §1), so no shipped behavior changes, which the third case proves. A
 * first-ever run is unchanged: it writes the cache it will read.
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
          const work = path.join(scratch, 'project')
          yield* fs.makeDirectory(work)

          /**
           * An entry that runs `main.ts` as the arguments given, the way a build's entry runs it: argv loses this file so
           * the entry still reads the run's own arguments, and the two variables Node reads before any JavaScript runs are
           * dropped, because a runner's `NODE_COMPILE_CACHE` would move the directory and any
           * `NODE_DISABLE_COMPILE_CACHE` (present at all, whatever its value) would disable the cache this test measures.
           * `build` is the stamp `apps/cli/build.ts` defines into the bundle; a source run has none.
           */
          const wrapper = (name: string, build?: string) =>
            Effect.map(
              fs.writeFileString(
                path.join(scratch, name),
                [
                  ...(build === undefined ? [] : [`globalThis.MAO_BUILD_ID = '${build}'`]),
                  'delete process.env.NODE_COMPILE_CACHE',
                  'delete process.env.NODE_DISABLE_COMPILE_CACHE',
                  'process.argv.splice(1, 1)',
                  'await import(process.argv[1])',
                  '',
                ].join('\n'),
              ),
              () => path.join(scratch, name),
            )
          const source = yield* wrapper('source.mjs')
          const stamped = yield* wrapper('stamped.mjs', 'compile-cache-test')
          const run = (entry: string, args: ReadonlyArray<string>, home: string, env: Record<string, string> = {}) =>
            runChild({
              command: 'node',
              args: [entry, main, ...args],
              cwd: work,
              env: { MAOCODE_HOME: home, MAOCODE_SHARED_SERVER: 'off', ...env },
            })

          // 1. A source run fills the cache under the installation it ran on.
          const home = path.join(scratch, 'home')
          yield* fs.makeDirectory(home)
          const cache = path.join(home, 'cache', 'node-compile')
          const help = yield* run(source, ['--help'], home)
          assert.strictEqual(help.exitCode, 0, help.stderr)
          assert.include(help.stdout, 'mao help <group>', 'the run answered its help, so it loaded the CLI’s modules')
          assert.isTrue(yield* fs.exists(cache), `a source run wrote no compile cache at ${cache}`)
          // Node stores one directory per runtime and ABI under the configured one, with the cache files inside it: a
          // directory with no entry under it would cache nothing.
          const versions = yield* fs.readDirectory(cache)
          assert.isNotEmpty(versions, 'the compile cache directory holds no per-runtime directory')
          const entries = yield* Effect.forEach(versions, version => fs.readDirectory(path.join(cache, version)))
          assert.isNotEmpty(entries.flat(), `the compile cache holds no entry (${versions.join(', ')}): Node wrote nothing, so the next run strips again`)

          // 2. The boot trace names the directory the run enabled, so a startup number says which cache it read.
          const traced = yield* run(source, ['--help'], home, { MAOCODE_BOOT_TRACE: '1' })
          assert.strictEqual(traced.exitCode, 0, traced.stderr)
          assert.include(traced.stderr, 'mao boot phases', 'the trace still prints its own table')
          const rows = traced.stderr.split('\n').filter(line => line.includes('compile cache'))
          assert.lengthOf(rows, 1, `the boot trace has no single compile cache row: ${JSON.stringify(rows)}`)
          assert.include(rows[0] ?? '', cache, `the compile cache row does not name ${cache}: ${rows[0]}`)
          assert.notInclude(traced.stdout, 'compile cache', 'the trace never reaches stdout')

          // 3. A stamped build enables nothing: the bundle's decision is unchanged.
          const stampedHome = path.join(scratch, 'stamped-home')
          yield* fs.makeDirectory(stampedHome)
          const built = yield* run(stamped, ['--help'], stampedHome, { MAOCODE_BOOT_TRACE: '1' })
          assert.strictEqual(built.exitCode, 0, built.stderr)
          assert.include(built.stdout, 'mao help <group>', 'the stamped entry ran the entry')
          assert.include(built.stderr, 'mao boot phases', 'the stamped run still traces its boot')
          assert.isFalse(
            yield* fs.exists(path.join(stampedHome, 'cache', 'node-compile')),
            'a stamped build wrote a compile cache: the bundle’s opt-in decision changed',
          )
          assert.notInclude(built.stderr, 'compile cache', 'a stamped build traced a compile cache row')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // Three source runs of the whole CLI.
    120_000,
  )
})
