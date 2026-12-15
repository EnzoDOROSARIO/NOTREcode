import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, PlatformError, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { bundleTui } from '../bench/bundle.ts'

const root = new URL('../../../', import.meta.url)

/** Every emitted file, joined: the iroh import lands in whichever chunk the bundler gives it. */
const readBundle = (fs: FileSystem.FileSystem, path: Path.Path, directory: string): Effect.Effect<string, PlatformError.PlatformError> =>
  Effect.gen(function* () {
    const names = yield* fs.readDirectory(directory)
    const parts = yield* Effect.forEach(names, name => {
      const file = path.join(directory, name)
      return Effect.flatMap(fs.stat(file), info => (info.type === 'Directory' ? readBundle(fs, path, file) : fs.readFileString(file)))
    })

    return parts.join('\n')
  })

const run = (args: ReadonlyArray<string>, options: { readonly cwd: string; readonly env?: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(ChildProcess.make('node', [...args], { ...options, extendEnv: true }))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )

      return { stdout, stderr, exitCode: Number(exitCode) }
    }),
  )

const Timings = Schema.Struct({ firstFrameMs: Schema.Number, connectedMs: Schema.Number })

describe('apps/tui/bench: the iroh native addon stays out of the TUI bundle', () => {
  it.live(
    'bundles the TUI instead of following the installed `.node` prebuild, and the bundle boots',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const project = yield* path.fromFileUrl(root)
        const work = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-tui-iroh-external-' })
        const dist = path.join(work, 'dist')

        // pnpm installs the host's iroh prebuild, so a bundler that resolves `require('@number0/iroh-…')` hits its
        // `.node` file and stops with UNLOADABLE_DEPENDENCY: the same pre-existing failure `--bundle` had on main.
        yield* Effect.promise(() => bundleTui({ entry: path.join(project, 'apps/tui/src/main.ts'), outDir: dist }))

        // The specifier survives as a runtime import (carrier-iroh reports IrohUnavailable when it cannot load), and no
        // chunk carries the addon's loader or a platform prebuild path.
        const bundle = yield* readBundle(fs, path, dist)
        assert.include(bundle, '@number0/iroh', 'the dynamic import must stay a runtime specifier')
        assert.notInclude(bundle, '@number0/iroh-')
        assert.notMatch(bundle, /iroh\.[a-z0-9-]+\.node/u)

        // `notre tui --hot` loads Vite at runtime; a release binary must neither embed the dev server nor lose the import.
        assert.notMatch(bundle, /node_modules[\\/]vite[\\/]/u, 'the Vite dev server stays out of the bundle')
        assert.match(bundle, /import\((["'`])vite\1\)/u, 'the --hot loader stays a runtime specifier')

        // The bench path itself: `--measure` draws the first frame, waits for the local runtime, prints its timings.
        const home = path.join(work, 'home')
        yield* fs.makeDirectory(home, { recursive: true })
        const measured = yield* run([path.join(dist, 'tui.mjs'), '--measure', '--home', home, '--project', work, '--color', 'none'], {
          cwd: work,
        })
        assert.strictEqual(measured.exitCode, 0, measured.stderr)
        const line =
          measured.stderr
            .trim()
            .split('\n')
            .findLast(entry => entry.startsWith('{')) ?? ''
        yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Timings))(line)
      }).pipe(Effect.provide(NodeServices.layer)),
    // One rolldown build of the TUI and its runtime, then one Node process that boots it to its first frame.
    180_000,
  )
})
