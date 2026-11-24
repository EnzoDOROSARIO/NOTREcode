// Builds the distributable CLI: one minified rolldown bundle for Node, then (when bun is on PATH) a compiled binary.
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

  // Release binary: `bun build --compile --bytecode --format=esm` clears the startup budgets the Node bundle cannot.
  const bun = (args: ReadonlyArray<string>) =>
    spawner
      .exitCode(ChildProcess.make('bun', ['build', '--compile', '--minify', ...args, entry], { cwd: root, stdout: 'inherit', stderr: 'inherit' }))
      .pipe(Effect.filterOrFail(code => code === 0))
  yield* Effect.andThen(
    bun(['--outfile', path.join(dist, 'mao-bun')]),
    bun(['--bytecode', '--format=esm', '--outfile', path.join(dist, 'mao-bun-bytecode')]),
  ).pipe(Effect.catch(() => Console.log('bun not available (nix run nixpkgs#bun -- node apps/cli/build.ts); skipped the compiled binaries')))
})

buildCli().pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
