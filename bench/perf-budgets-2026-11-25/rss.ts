/**
 * RSS of the shipped CLI, the two ways the budget can be read:
 *
 *   node bench/perf-budgets-2026-11-25/rss.ts [runs=5]
 *
 * 1. `one-shot`: the peak resident set of `mao --version` (no runtime boot), read from `/usr/bin/time -l`'s
 *    "maximum resident set size" — the number the retired startup spike compared 23 MB (Bun) against 50 MB (Node).
 * 2. `idle`: the resident set of `mao --profile minimal repl`, a booted minimal-profile process waiting on stdin,
 *    sampled 2 s after spawn with `ps`; the stdin pipe stays open so the REPL does not treat input as ended.
 *
 * The budget is plans/03-harness.md "Performance budgets": minimal profile idle RSS < 50 MB. The artifacts are built by
 * `node apps/cli/build.ts --out-dir /tmp/mao-perf-budgets-2026-11-25/dist` and live outside the repo. Appends JSON lines
 * to `results/rss.jsonl`.
 */
import { NodeServices } from '@effect/platform-node'
import { Clock, Console, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Host } from '../../packages/host/src/index.ts'

const ordered = (values: ReadonlyArray<number>) => values.toSorted((left, right) => left - right)
const medianOf = (values: ReadonlyArray<number>) => {
  const sorted = ordered(values)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length === 0 ? Number.NaN : sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? Number.NaN)
}
const round = (value: number) => Math.round(value * 10) / 10
const stats = (values: ReadonlyArray<number>) => ({
  medianMb: round(medianOf(values)),
  minMb: round(ordered(values)[0] ?? Number.NaN),
  maxMb: round(ordered(values)[values.length - 1] ?? Number.NaN),
  samplesMb: values.map(value => round(value)),
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const node = (yield* Host).execPath
  const runs = Number(globalThis.process?.argv[2] ?? '5')
  const here = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const dist = path.resolve(globalThis.process?.env?.MAO_PERF_DIST ?? '/tmp/mao-perf-budgets-2026-11-25/dist')
  const bundle = path.join(dist, 'mao.mjs')
  const binary = path.join(dist, 'mao-bun-bytecode')
  const home = path.join('/tmp/mao-perf-budgets-2026-11-25', 'work', 'rss-home')
  yield* fs.makeDirectory(home, { recursive: true })
  const env = { MAOCODE_HOME: home, NODE_NO_WARNINGS: '1' }
  const machine = {
    cpu: yield* spawner.string(ChildProcess.make('sysctl', ['-n', 'machdep.cpu.brand_string'])).pipe(Effect.map(text => text.trim())),
    cores: yield* spawner.string(ChildProcess.make('sysctl', ['-n', 'hw.ncpu'])).pipe(Effect.map(text => text.trim())),
    node: globalThis.process?.version ?? 'unavailable',
  }
  const results = path.join(here, 'results', 'rss.jsonl')
  yield* fs.makeDirectory(path.dirname(results), { recursive: true })
  const record = (entry: Readonly<Record<string, string | number | boolean>>) =>
    Effect.gen(function* () {
      const line = JSON.stringify({ at: new Date(yield* Clock.currentTimeMillis).toISOString(), machine, ...entry })
      yield* Console.log(line)
      yield* fs.writeFileString(results, `${line}\n`, { flag: 'a' })
    })

  const variants: ReadonlyArray<{ readonly name: string; readonly command: ReadonlyArray<string> }> = [
    { name: 'node bundle', command: [node, bundle] },
    { name: 'bun bytecode binary', command: [binary] },
  ]

  // Peak RSS of a one-shot command: macOS `time -l -o <file>` writes its report (including the maximum resident set
  // size, in bytes) to a file, since the report goes to stderr and a child's streams are captured separately.
  const peak = (command: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const report = path.join('/tmp/mao-perf-budgets-2026-11-25', 'work', 'time-report.txt')
      yield* spawner.exitCode(
        ChildProcess.make('/usr/bin/time', ['-l', '-o', report, ...command, '--version'], { env, extendEnv: true, stdout: 'ignore', stderr: 'ignore' }),
      )
      const text = yield* fs.readFileString(report)
      return Number(/(\d+)\s+maximum resident set size/u.exec(text)?.[1] ?? Number.NaN) / 2 ** 20
    })
  for (const variant of variants) {
    const samples = yield* Effect.forEach(Array.from({ length: runs }), () => peak(variant.command))
    yield* record({ entry: 'mao --version peak RSS (one-shot, time -l)', variant: variant.name, runs, ...stats(samples) })
  }

  // Idle RSS of a long-lived minimal-profile process: spawn, wait 2 s, read the resident set, stop only this pid.
  const idle = (command: ReadonlyArray<string>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(command[0] ?? '', [...command.slice(1), '--profile', 'minimal', 'repl'], { env, extendEnv: true, stdin: 'pipe', stdout: 'ignore' }),
        )
        // The REPL treats SIGTERM as an interrupt (it keeps running), so the sample is stopped with SIGKILL.
        yield* Effect.addFinalizer(() => Effect.ignore(handle.kill({ killSignal: 'SIGKILL' })))
        // The REPL prints its banner and `mao › ` prompt on stderr once it is booted: that is the idle signal, not a sleep.
        // The prompt is written without a trailing newline, so match the stream's text chunks, not split lines.
        const ready = yield* handle.stderr.pipe(
          Stream.decodeText(),
          Stream.takeUntil(text => text.includes('mao ›') || text.includes('maocode REPL')),
          Stream.runDrain,
          Effect.timeoutOption('60 seconds'),
        )
        if (Option.isNone(ready)) return yield* Effect.die(new Error(`${command[0]} never reached the REPL prompt`))
        const rss = yield* spawner.string(ChildProcess.make('ps', ['-o', 'rss=', '-p', String(handle.pid)]))
        return Number(rss.trim()) / 1024
      }),
    )
  for (const variant of variants) {
    const samples = yield* Effect.forEach(Array.from({ length: runs }), () => idle(variant.command))
    yield* record({ entry: 'mao --profile minimal repl idle RSS (2 s after spawn)', variant: variant.name, runs, ...stats(samples) })
  }
  yield* Console.log(`dist ${dist}`)
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

await Effect.runPromise(program)
