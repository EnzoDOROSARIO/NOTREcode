// Builds the distributable CLI: one minified rolldown bundle for Node, then (when bun is on PATH) the Bun bytecode binary,
// the default install artifact (`dist/mao-bun-bytecode`, installed as `mao`). `--plain-binary` also builds `dist/mao-bun`.
import { NodeRuntime, NodeServices } from '@effect/platform-node'
import { Console, Effect, FileSystem, Path, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { build } from 'rolldown'

const buildCli = Effect.fn('cli build')(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const argv = yield* (yield* Stdio.Stdio).args
  const root = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  // `--out-dir <dir>` builds elsewhere, so a test can own its bundle while another build rewrites `dist/`.
  const outDirFlag = argv.indexOf('--out-dir')
  const dist = outDirFlag === -1 ? path.join(root, 'dist') : path.resolve(argv[outDirFlag + 1] ?? 'dist')
  const binaries = !argv.includes('--no-binaries')
  const plainBinary = argv.includes('--plain-binary')
  const entry = path.join(root, 'src/main.ts')

  yield* fs.remove(dist, { recursive: true, force: true })
  yield* fs.makeDirectory(dist, { recursive: true })

  // Dynamic imports stay lazy only when they are real chunks; the entry is one file and each command keeps its own.
  yield* Effect.promise(() =>
    build({
      input: entry,
      platform: 'node',
      // Bun's embedded SQLite has no ESM specifier for a Node bundle; only the Bun-compiled binary ever imports it.
      external: ['bun:sqlite'],
      logLevel: 'warn',
      output: { dir: dist, entryFileNames: 'mao.mjs', format: 'esm', minify: true, codeSplitting: true, chunkFileNames: 'chunks/[name]-[hash].mjs' },
    }),
  )

  const bundle = yield* fs.stat(path.join(dist, 'mao.mjs'))
  yield* Console.log(`dist/mao.mjs\t${(Number(bundle.size) / 1024).toFixed(0)} KiB`)
  if (!binaries) return

  // Release binary: `bun build --compile --bytecode --format=esm` clears the startup budgets the Node bundle cannot
  // (README "Build and packaging" has the numbers). `--format=esm`: the bytecode variant defaults to CJS, which rejects
  // the entry's top-level await. It compiles rolldown's output, not the sources: Bun 1.4.2 drops the binding of `export * from
  // "ws"` in `@effect/platform-node-shared/NodeWS`, so `mao serve` died with `ReferenceError: ws is not defined`
  // (plans/upstream-issues.md row 4).
  const bun = (name: string, args: ReadonlyArray<string>) =>
    spawner
      .exitCode(
        ChildProcess.make('bun', ['build', '--compile', '--minify', ...args, '--outfile', path.join(dist, name), path.join(dist, 'mao.mjs')], {
          cwd: root,
          stdout: 'inherit',
          stderr: 'inherit',
        }),
      )
      .pipe(
        Effect.filterOrFail(code => code === 0),
        Effect.andThen(fs.stat(path.join(dist, name))),
        Effect.andThen(info => Console.log(`dist/${name}\t${(Number(info.size) / 1024 / 1024).toFixed(0)} MiB`)),
      )
  yield* Effect.andThen(bun('mao-bun-bytecode', ['--bytecode', '--format=esm']), plainBinary ? bun('mao-bun', []) : Effect.void).pipe(
    Effect.catch(() => Console.log('bun not available (nix run nixpkgs#bun -- node apps/cli/build.ts); skipped the compiled binary')),
  )
})

buildCli().pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
