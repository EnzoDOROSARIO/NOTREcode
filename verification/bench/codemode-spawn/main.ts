// What a code-mode program costs to start: `src/sandbox.ts` gives every program its own `node --permission` child, and
// this bench runs trivial programs through the same `makeSandbox` the `codemode.run` operation uses, one process each, and
// reports spawn → first output.
//
// A trivial program (`return 1`, no `api` call) answers in a single line, its `done` message, so the time until that line
// arrives is both the spawn cost and the cost of the program: nothing else runs in the child. Raise the program's own
// work and the number moves with it — `plugins/codemode/bench/spawn.ts` splits spawn-ready from the program's run for
// exactly that reason.
//
// Run: node verification/bench/codemode-spawn/main.ts [--runs 20] [--warmup 2] [--json]
//
// This is a bench, not a test: it never asserts on time, and the numbers are the machine's (see the README).
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { Clock, Effect, Layer, Stdio } from 'effect'
import type { CallReply } from '../../../plugins/codemode/src/sandbox.ts'
import { defaultLimits, makeSandbox } from '../../../plugins/codemode/src/sandbox.ts'

interface Options {
  readonly runs: number
  readonly warmup: number
  readonly json: boolean
}

const parse = (args: ReadonlyArray<string>): Options => {
  const value = (flag: string, fallback: number, minimum: number) => {
    const index = args.indexOf(flag)
    const parsed = Number(index === -1 ? undefined : args[index + 1])
    return Number.isInteger(parsed) && parsed >= minimum ? parsed : fallback
  }
  return { runs: value('--runs', 20, 1), warmup: value('--warmup', 2, 0), json: args.includes('--json') }
}

interface Summary {
  readonly count: number
  readonly median: number
  readonly p95: number
  readonly mean: number
  readonly min: number
  readonly max: number
}

const percentile = (sorted: ReadonlyArray<number>, fraction: number) => sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] ?? 0

const summarise = (samples: ReadonlyArray<number>): Summary => {
  const sorted = [...samples].sort((left, right) => left - right)
  const total = sorted.reduce((sum, value) => sum + value, 0)
  return {
    count: sorted.length,
    median: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    mean: sorted.length === 0 ? 0 : total / sorted.length,
    min: sorted[0] ?? 0,
    max: sorted.at(-1) ?? 0,
  }
}

/** Milliseconds until the sandbox returned the program's first (and only) output line. */
const launch = (sandbox: Awaited<ReturnType<typeof makeSandbox>>, program: string) =>
  Effect.gen(function* () {
    const answer: CallReply = { ok: true, value: null }
    const started = yield* Clock.currentTimeNanos
    const outcome = yield* sandbox.execute({ code: program, operations: [], limits: defaultLimits, call: () => Effect.succeed(answer) })
    const millis = Number((yield* Clock.currentTimeNanos) - started) / 1e6
    if (!outcome.ok) return yield* Effect.fail(new Error(`the trivial program failed: ${JSON.stringify(outcome.error)}`))

    return millis
  })

const program = Effect.gen(function* () {
  const options = parse(yield* (yield* Stdio.Stdio).args)
  const host = yield* Host
  const sandbox = yield* makeSandbox()
  const trivial = 'return 1'

  for (let index = 0; index < options.warmup; index++) yield* launch(sandbox, trivial)

  const samples: Array<number> = []
  for (let index = 0; index < options.runs; index++) samples.push(yield* launch(sandbox, trivial))
  const summary = summarise(samples)
  const where = { platform: host.platform, arch: host.arch, node: host.nodeVersion ?? 'unknown', execPath: host.execPath }

  if (options.json) {
    yield* Effect.log(JSON.stringify({ host: where, runs: options.runs, warmup: options.warmup, launchMs: summary, samples }))
    return
  }
  yield* Effect.log(`${where.platform}/${where.arch}, Node ${where.node}: ${options.runs} trivial programs, ${options.warmup} warmup runs not counted`)
  yield* Effect.log(
    `spawn → first output   median ${summary.median.toFixed(0)} ms   p95 ${summary.p95.toFixed(0)} ms   mean ${summary.mean.toFixed(0)} ms   min ${summary.min.toFixed(0)}   max ${summary.max.toFixed(0)}`,
  )
  yield* Effect.log(`samples (ms): ${samples.map(ms => ms.toFixed(0)).join(' ')}`)
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode))))
