// What a cold code-mode program costs: one `node --permission` child per program (`src/sandbox.ts`). Spawn-ready — the
// child boots, loads the runner and can take a start line — is measured separately from the program's own run, so the
// child's boot is not read as a cost of the program. The boot row spawns the same command line as `makeSandbox`'s
// `commandFor` directly, because the runner writes nothing before a program arrives.
// Run: node plugins/codemode/bench/spawn.ts [launches] — defaults to 20 launches per row.
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { Clock, Effect, Layer, Path, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { CallReply } from '../src/sandbox.ts'
import { defaultLimits, makeSandbox } from '../src/sandbox.ts'

interface Summary {
  readonly median: number
  readonly p95: number
  readonly min: number
  readonly max: number
}

const percentile = (sorted: ReadonlyArray<number>, fraction: number) => sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] ?? 0

const summarise = (samples: ReadonlyArray<number>): Summary => {
  const sorted = [...samples].sort((left, right) => left - right)
  return { median: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), min: sorted[0] ?? 0, max: sorted.at(-1) ?? 0 }
}

/** Milliseconds one effect took. */
const sample = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const start = yield* Clock.currentTimeNanos
    yield* effect

    return Number((yield* Clock.currentTimeNanos) - start) / 1e6
  })

const program = Effect.gen(function* () {
  const count = Number((yield* (yield* Stdio.Stdio).args)[0] ?? 20)
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const node = (yield* Host).execPath
  const runner = yield* path.fromFileUrl(new URL('../src/sandbox-runner.ts', import.meta.url))
  const command = [
    '--permission',
    `--allow-fs-read=${runner}`,
    '--disallow-code-generation-from-strings',
    '--no-warnings',
    `--max-old-space-size=${defaultLimits.maxMemoryMb}`,
    runner,
  ]
  const sandbox = yield* makeSandbox()
  const answer: CallReply = { ok: true, value: 'Ada' }
  const nil: CallReply = { ok: true, value: null }

  const boot = sample(
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make(node, command, { env: {}, extendEnv: false }))
        // Closing stdin without a start line leaves the runner with nothing to run: it exits as soon as it is up.
        yield* Stream.run(Stream.empty, handle.stdin)
        yield* handle.exitCode
      }),
    ),
  )
  const empty = sample(sandbox.execute({ code: 'return null', operations: [], limits: defaultLimits, call: () => Effect.succeed(nil) }))
  const call = sample(
    sandbox.execute({
      code: 'const name = await api.demo.name({})\nreturn name',
      operations: ['demo.name'],
      limits: defaultLimits,
      call: () => Effect.succeed(answer),
    }),
  )

  // A program whose own run is known to take 100 ms: if the launch row moves by that much, the split between boot and
  // run is real and the rows above would show a program cost that is there.
  const busy = sample(
    sandbox.execute({
      code: 'const until = Date.now() + 100\nwhile (Date.now() < until) {}\nreturn null',
      operations: [],
      limits: defaultLimits,
      call: () => Effect.succeed(nil),
    }),
  )

  const boots: Array<number> = []
  const programs: Array<number> = []
  const calls: Array<number> = []
  const loops: Array<number> = []
  for (let launch = 0; launch < count; launch++) {
    boots.push(yield* boot)
    programs.push(yield* empty)
    calls.push(yield* call)
    loops.push(yield* busy)
  }

  const booted = summarise(boots)
  const launched = summarise(programs)
  const called = summarise(calls)
  const looped = summarise(loops)
  const line = (name: string, summary: Summary) =>
    `${name.padEnd(48)} median ${summary.median.toFixed(0).padStart(4)} ms   p95 ${summary.p95.toFixed(0).padStart(4)} ms   min ${summary.min.toFixed(0)}   max ${summary.max.toFixed(0)}`
  yield* Effect.log(`${count} cold launches per row`)
  yield* Effect.log(line('spawn-ready (spawn, then exit, no program)', booted))
  yield* Effect.log(line('launch of an empty program (spawn → done)', launched))
  yield* Effect.log(line('launch of a program making one api call', called))
  yield* Effect.log(line('launch of a program busy-looping 100 ms', looped))
  // Paired, one launch against its own boot, so a drift in machine load over the run does not land in the difference.
  yield* Effect.log(line('the empty program alone (launch − its own spawn-ready)', summarise(programs.map((ms, index) => ms - (boots[index] ?? 0)))))
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode))))
