import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Schema, Stdio } from 'effect'
import { connectLocal } from '../../packages/sdk/src/index.ts'

/**
 * The memory-growth bench: N scripted turns and N `threads.watch` subscribe/unsubscribe cycles in one runtime, with the
 * heap read after a forced GC at round 10 and at round N. A per-turn retention (a subscription that never releases, a
 * cache that keeps a turn's context) shows up as growth between those two reads; a steady runtime stays flat.
 *
 *   node --expose-gc bench/memory/growth.ts [--turns 40] [--baseline-round 10] [--max-growth-mb 8] [--json]
 *
 * `--expose-gc` is required: heap after GC is the metric, and a reading without a forced collection is noise. This is a
 * bench, not a unit test: it asserts on heap, never on wall time. `verification/src/checks/memory.ts` (`memory/growth`,
 * row MEM2) runs it as the slow periodic check.
 */

class MemoryGrowthUnsupported extends Schema.TaggedError<MemoryGrowthUnsupported>()('MemoryGrowthUnsupported', {
  message: Schema.String,
  hint: Schema.String,
}) {}

class MemoryGrowthFailed extends Schema.TaggedError<MemoryGrowthFailed>()('MemoryGrowthFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

interface GrowthOptions {
  readonly turns: number
  readonly baselineRound: number
  readonly maxGrowthMb: number
  readonly json: boolean
}

const defaults: GrowthOptions = { turns: 40, baselineRound: 10, maxGrowthMb: 8, json: false }

const parse = (args: ReadonlyArray<string>): GrowthOptions => {
  const value = (flag: string, fallback: number) => {
    const index = args.indexOf(flag)
    const raw = index === -1 ? undefined : args[index + 1]
    const parsed = Number(raw)
    return raw === undefined || !Number.isInteger(parsed) ? fallback : parsed
  }
  return {
    turns: value('--turns', defaults.turns),
    baselineRound: value('--baseline-round', defaults.baselineRound),
    maxGrowthMb: value('--max-growth-mb', defaults.maxGrowthMb),
    json: args.includes('--json'),
  }
}

const megabyte = 1024 * 1024
const mb = (bytes: number) => Math.round((bytes / megabyte) * 10) / 10

/** Forces a full collection, then reads this process's heap: the one metric a retention bug cannot hide behind. */
const heapAfterGc = async () => {
  for (let attempt = 0; attempt < 3; attempt++) {
    gc()
    await new Promise(resolve => setImmediate(resolve))
  }
  return process.memoryUsage().heapUsed
}

/** One scripted turn on the thread, every model call answered from the script, no provider and no network. */
const turn = (client: ReturnType<typeof connectLocal>, thread: string, index: number) =>
  Effect.tryPromise({
    try: () => client.chat(thread, `turn ${index}`),
    catch: error =>
      new MemoryGrowthFailed({
        message: `scripted turn ${index} failed: ${String(error)}`,
        hint: 'Run the bench by hand; the check cannot tell a memory regression from a broken turn.',
      }),
  })

/** Subscribes to `threads.watch`, reads its snapshot, and cancels it: the cycle a UI or `mao threads tail` repeats. */
const watchCycle = (client: ReturnType<typeof connectLocal>) =>
  Effect.tryPromise({
    try: async () => {
      const iterator = client.stream('threads.watch', {})[Symbol.asyncIterator]()
      try {
        await iterator.next()
      } finally {
        await iterator.return?.()
      }
    },
    catch: error =>
      new MemoryGrowthFailed({
        message: `a threads.watch cycle failed: ${String(error)}`,
        hint: 'Run the bench by hand; the check cannot tell a memory regression from a broken subscription.',
      }),
  })

const scripted = (turns: number) => Array.from({ length: turns }, (_, index) => ({ text: [`reply ${index}`] }))

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const args = yield* (yield* Stdio.Stdio).args
  const options = parse(args)
  if (globalThis.gc === undefined)
    return yield* new MemoryGrowthUnsupported({
      message: 'heap-after-GC needs the V8 GC hook, which this run did not expose',
      hint: 'Run `node --expose-gc bench/memory/growth.ts`; the periodic memory/growth check passes the flag for you.',
    })
  if (options.baselineRound < 1 || options.turns <= options.baselineRound)
    return yield* new MemoryGrowthUnsupported({
      message: `--turns (${options.turns}) must be greater than --baseline-round (${options.baselineRound}), and the baseline at least 1`,
      hint: 'Run `node --expose-gc bench/memory/growth.ts --turns 40 --baseline-round 10`.',
    })

  const home = yield* fs.makeTempDirectory({ prefix: 'maocode-growth-' })
  const client = connectLocal({
    home,
    project: null,
    capabilities: ['models', 'agent-loop'],
    scripted: scripted(options.turns),
  })
  const samples: Array<{ readonly round: number; readonly heapMb: number }> = []
  const read = async (round: number) => {
    samples.push({ round, heapMb: mb(await heapAfterGc()) })
  }

  yield* Effect.ensuring(
    Effect.gen(function* () {
      const created = yield* Effect.tryPromise({
        try: () => client.threads.create({ title: 'memory growth' }),
        catch: error =>
          new MemoryGrowthFailed({
            message: `the runtime did not create the bench thread: ${String(error)}`,
            hint: 'Run `node apps/cli/src/main.ts threads list` with the same build; the growth check needs a bootable local runtime.',
          }),
      })
      for (let round = 1; round <= options.turns; round++) {
        yield* turn(client, created.id, round)
        yield* watchCycle(client)
        if (round === options.baselineRound || round === options.turns) yield* Effect.promise(() => read(round))
      }
    }),
    Effect.promise(() => client.close()).pipe(Effect.ignore),
  )
  yield* fs.remove(home, { recursive: true, force: true }).pipe(Effect.ignore)

  const baseline = samples[0]
  const final = samples.at(-1)
  if (baseline === undefined || final === undefined)
    return yield* new MemoryGrowthFailed({ message: 'the bench recorded no heap sample', hint: 'Run it by hand; this is a bench defect.' })
  const growthMb = Math.round((final.heapMb - baseline.heapMb) * 10) / 10
  const verdict = growthMb <= options.maxGrowthMb ? 'pass' : 'fail'
  const report = {
    row: 'MEM2',
    turns: options.turns,
    baselineRound: options.baselineRound,
    baselineHeapMb: baseline.heapMb,
    finalHeapMb: final.heapMb,
    growthMb,
    maxGrowthMb: options.maxGrowthMb,
    verdict,
    samples,
  }
  yield* Console.log(JSON.stringify(report))
  yield* Console.error(
    `memory growth · ${options.turns} scripted turns + ${options.turns} threads.watch cycles · heap after GC ${baseline.heapMb} → ${final.heapMb} MB (${growthMb >= 0 ? '+' : ''}${growthMb} MB, bound ${options.maxGrowthMb} MB): ${verdict}`,
  )
  return verdict === 'pass' ? 0 : 1
})

const exitCode = await Effect.runPromise(
  program.pipe(
    Effect.catchTags({
      MemoryGrowthUnsupported: error => Console.error(`${error.message}\n${error.hint}`).pipe(Effect.as(2)),
      MemoryGrowthFailed: error => Console.error(`${error.message}\n${error.hint}`).pipe(Effect.as(1)),
    }),
    Effect.provide(NodeServices.layer),
  ),
)
process.exitCode = exitCode
