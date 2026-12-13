// What `codemode.prestart` buys: a program on a cold sandbox (one `node --permission` child spawned for it) against a
// program on the pre-started child, through the same `makeSandbox` the `codemode.run` operation uses, and what that idle
// child costs in memory while it waits.
//
// Rows (milliseconds, `execute` call → outcome, program `return 1`):
//   1. cold          prestart off: the child is spawned for the program
//   2. prestarted    prestart on, waiting for the refill and then --gap-ms between programs: the claim path. The
//                    gap stands in for the model's turn between two programs (seconds in practice); without it the
//                    claimed child may still be booting, which row 3 shows
//   3. back-to-back  prestart on, no wait: what a burst gets while the refill is still booting
//   4. idle memory   the waiting child, one sample per second (macOS `footprint`, RSS elsewhere)
//
// Run: node verification/bench/codemode-prestart/main.ts [--backend process|psychoscript|quickjs] [--workload trivial|agent] [--runs 20] [--warmup 2] [--gap-ms 500] [--memory-seconds 5] [--json]
//
// `--workload agent` swaps `return 1` for an agent-ish program: ten sequential operation calls (`files.read`, answered
// by the host with a small file body) whose results the program folds into one value, so the rows include ten
// call/reply round trips over the child's pipes.
//
// `--backend psychoscript` runs the same rows with the interpreter inside the child; its cold row includes the import.
//
// This is a bench, not a test: it never asserts on time, and the numbers are the machine's (see the README).
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { Clock, Effect, Layer, Option, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { CallReply, Sandbox } from '../../../plugins/codemode/src/sandbox.ts'
import { defaultLimits, makeSandbox } from '../../../plugins/codemode/src/sandbox.ts'
import { Samples } from '../memory/sample.ts'

interface Options {
  readonly runs: number
  readonly warmup: number
  readonly memorySeconds: number
  readonly gapMs: number
  readonly json: boolean
  readonly backend: 'process' | 'psychoscript' | 'quickjs'
  readonly workload: 'trivial' | 'agent'
}

const parse = (args: ReadonlyArray<string>): Options => {
  const value = (flag: string, fallback: number, minimum: number) => {
    const index = args.indexOf(flag)
    const parsed = Number(index === -1 ? undefined : args[index + 1])
    return Number.isInteger(parsed) && parsed >= minimum ? parsed : fallback
  }
  return {
    runs: value('--runs', 20, 1),
    warmup: value('--warmup', 2, 0),
    memorySeconds: value('--memory-seconds', 5, 1),
    gapMs: value('--gap-ms', 500, 0),
    json: args.includes('--json'),
    backend: args.includes('psychoscript') ? 'psychoscript' : args.includes('quickjs') ? 'quickjs' : 'process',
    workload: args.includes('agent') ? 'agent' : 'trivial',
  }
}

const percentile = (sorted: ReadonlyArray<number>, fraction: number) => sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] ?? 0

const summarise = (samples: ReadonlyArray<number>) => {
  const sorted = [...samples].sort((left, right) => left - right)
  return { median: percentile(sorted, 0.5), p95: percentile(sorted, 0.95), min: sorted[0] ?? 0, max: sorted.at(-1) ?? 0 }
}

const answer: CallReply = { ok: true, value: { text: 'export const value = 1\n'.repeat(40) } }

const workloads = {
  trivial: { code: 'return 1', operations: [] },
  agent: {
    code: 'let bytes = 0\nfor (let index = 0; index < 10; index++) {\n  const file = await api.files.read({ path: "src/file-" + index + ".ts" })\n  bytes += file.text.length\n}\nreturn bytes',
    operations: ['files.read'],
  },
} as const

const launch = (sandbox: Sandbox, workload: Options['workload']) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeNanos
    const outcome = yield* sandbox.execute({ ...workloads[workload], limits: defaultLimits, call: () => Effect.succeed(answer) })
    const millis = Number((yield* Clock.currentTimeNanos) - started) / 1e6
    if (!outcome.ok) return yield* Effect.fail(new Error(`the trivial program failed: ${JSON.stringify(outcome.error)}`))

    return millis
  })

/** The idle child's pid; waits for a refill already under way, so the next launch takes the claim path. */
const idlePid = (sandbox: Sandbox) =>
  sandbox.prestarted.pipe(Effect.flatMap(Option.match({ onNone: () => Effect.fail(new Error('no idle child became ready')), onSome: Effect.succeed })))

const measure = (options: Options, sandbox: Sandbox, before: Effect.Effect<unknown, Error>) =>
  Effect.gen(function* () {
    for (let index = 0; index < options.warmup; index++) {
      yield* before
      yield* launch(sandbox, options.workload)
    }
    const samples: Array<number> = []
    for (let index = 0; index < options.runs; index++) {
      yield* before
      samples.push(yield* launch(sandbox, options.workload))
    }

    return samples
  })

const program = Effect.gen(function* () {
  const options = parse(yield* (yield* Stdio.Stdio).args)
  const host = yield* Host
  const cold = yield* makeSandbox({ backend: options.backend })
  const warm = yield* makeSandbox({ prestart: true, backend: options.backend })

  const rows = {
    cold: yield* measure(options, cold, Effect.void),
    prestarted: yield* measure(options, warm, idlePid(warm).pipe(Effect.andThen(Effect.sleep(`${options.gapMs} millis`)))),
    'back-to-back': yield* measure(options, warm, Effect.void),
  }
  const idle = yield* Samples.window({ pid: yield* idlePid(warm), seconds: options.memorySeconds })
  const memory = {
    footprintMb: Samples.stats(idle.map(sample => sample.footprintMb)),
    rssMb: Samples.stats(idle.map(sample => sample.rssMb)),
  }
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const load = yield* spawner.string(ChildProcess.make('uptime', [])).pipe(
    Effect.map(text => /load averages?:\s*(.*)$/u.exec(text.trim())?.[1] ?? 'unknown'),
    Effect.orElseSucceed(() => 'unknown'),
  )
  const where = { platform: host.platform, arch: host.arch, node: host.nodeVersion ?? 'unknown', load }

  if (options.json) {
    const summaries = Object.fromEntries(Object.entries(rows).map(([name, samples]) => [name, summarise(samples)]))
    yield* Effect.log(
      JSON.stringify({
        host: where,
        backend: options.backend,
        workload: options.workload,
        runs: options.runs,
        warmup: options.warmup,
        launchMs: summaries,
        idleMemory: memory,
        samples: rows,
      }),
    )
    return
  }
  yield* Effect.log(
    `${where.platform}/${where.arch}, Node ${where.node}, load average ${where.load}, backend ${options.backend}, workload ${options.workload}: ${options.runs} programs per row, ${options.warmup} warmup, ${options.gapMs} ms gap`,
  )
  for (const [name, samples] of Object.entries(rows)) {
    const summary = summarise(samples)
    yield* Effect.log(
      `${name.padEnd(13)} median ${summary.median.toFixed(1)} ms   p95 ${summary.p95.toFixed(1)}   min ${summary.min.toFixed(1)}   max ${summary.max.toFixed(1)}`,
    )
  }
  yield* Effect.log(
    `idle child    footprint median ${memory.footprintMb.median} MB (min ${memory.footprintMb.min}, max ${memory.footprintMb.max})   RSS median ${memory.rssMb.median} MB (min ${memory.rssMb.min}, max ${memory.rssMb.max}), ${options.memorySeconds} samples`,
  )
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode))))
