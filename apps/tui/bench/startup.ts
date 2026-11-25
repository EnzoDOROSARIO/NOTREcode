/**
 * TUI startup: spawns the TUI with `--measure` N times against a fresh installation and reports the median time from
 * process start to the first frame and to `connected` (the local runtime booted and answered).
 *
 *   node apps/tui/bench/startup.ts [runs=7]            # the sources, as `node src/main.ts` runs them
 *   node apps/tui/bench/startup.ts [runs=7] --bundle   # a rolldown bundle with the compile cache, as `mao` ships
 */
import { NodeRuntime, NodeServices } from '@effect/platform-node'
import { Host } from '@maocode/host'
import { Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { build } from 'rolldown'

const Timings = Schema.Struct({ firstFrameMs: Schema.Number, connectedMs: Schema.Number })
const decodeTimings = Schema.decodeUnknownEffect(Schema.fromJsonString(Timings))

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const args = yield* (yield* Stdio.Stdio).args
  const env = yield* host.env
  const bundle = args.includes('--bundle')
  const runs = Number(args.find(argument => /^\d+$/u.test(argument)) ?? '7')
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-tui-bench-' })
  const home = path.join(root, 'home')
  yield* fs.makeDirectory(home, { recursive: true })
  const source = path.join(import.meta.dirname, '..', 'src', 'main.ts')
  const entry = bundle ? path.join(root, 'dist', 'tui.mjs') : source
  if (bundle)
    yield* Effect.promise(() =>
      build({
        input: source,
        platform: 'node',
        external: ['bun:sqlite'],
        logLevel: 'silent',
        output: { dir: path.join(root, 'dist'), entryFileNames: 'tui.mjs', format: 'esm', minify: true, codeSplitting: true },
      }),
    )
  const samples: Array<typeof Timings.Type> = []
  for (let run = 0; run < runs; run++) {
    const sample = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(host.execPath, [entry, '--measure', '--home', home, '--project', root, '--color', 'none'], {
            cwd: root,
            env: { ...env, NODE_COMPILE_CACHE: path.join(root, 'compile-cache') },
          }),
        )
        yield* Effect.forkScoped(Stream.runDrain(handle.stdout))
        const stderr = yield* handle.stderr.pipe(Stream.decodeText(), Stream.mkString)
        yield* handle.exitCode
        const line =
          stderr
            .trim()
            .split('\n')
            .findLast(entry => entry.startsWith('{')) ?? ''
        return yield* decodeTimings(line)
      }),
    )
    samples.push(sample)
  }
  const report = {
    mode: bundle ? 'bundle + compile cache' : 'sources',
    runs,
    node: host.nodeVersion ?? 'unknown',
    platform: `${host.platform}-${host.arch}`,
    firstFrameMs: Math.round(median(samples.map(sample => sample.firstFrameMs))),
    connectedMs: Math.round(median(samples.map(sample => sample.connectedMs))),
    coldConnectedMs: Math.round(samples[0]?.connectedMs ?? Number.NaN),
  }
  yield* Console.log(JSON.stringify(report, null, 2))
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
