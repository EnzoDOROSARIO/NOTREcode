// What batching a read-only tool step buys (plans/17 NF8): ten real file reads through `scheduleTools`
// (`src/tool-scheduler.ts`), the same calls at concurrency 1 and at a cap of 8, alternated round by round on one file.
// Wall time is what the step costs; the summed per-read latency is what a step that ran the reads one after another
// would have paid, so the gap between the two says whether batching is worth its choreography. Correctness is part of
// the run: the ten reads must commit in call order with the file's size, or the script exits non-zero.
//
// Run: node plugins/agent-loop/bench/tool-batch.ts [rounds] [calls] [MiB per file]
//
// The scope below has no journal: this plugin's own dependency set has no SQLite driver (the runs engine needs one),
// so a bench here cannot start `runsPlugin`. `scheduleTools` reads `mode` from the scope and forwards `settleSkip`;
// every other member belongs to `activity`, which this script does not call, so reaching one dies loudly.
import * as NodeServices from '@effect/platform-node/NodeServices'
import { RunScope, type RunScopeShape } from '@notrecode/runs/scope'
import { Clock, Console, Effect, FileSystem, Stdio } from 'effect'
import { scheduleTools } from '../src/tool-scheduler.ts'

const journalFree = (): RunScopeShape => {
  const reached = (name: string) => Effect.die(new Error(`tool-batch: scheduleTools reached scope.${name}, which this bench never drives`))
  return {
    runId: 'bench-tool-batch',
    epoch: 0,
    mode: 'forward',
    recording: false,
    progress: () => reached('progress'),
    record: () => reached('record'),
    runsOn: () => reached('runsOn'),
    verify: () => reached('verify'),
    lookup: () => reached('lookup'),
    boundary: reached('boundary'),
    stopRequested: Effect.never,
    takenOver: reached('takenOver'),
    started: () => reached('started'),
    failed: () => reached('failed'),
    commit: () => reached('commit'),
    registerCompensation: () => reached('registerCompensation'),
    pendingSkip: () => reached('pendingSkip'),
    settleSkip: () => reached('settleSkip'),
    nextApprovalKey: reached('nextApprovalKey'),
    approval: () => reached('approval'),
    liveApproval: () => reached('liveApproval'),
    nextWaitKey: reached('nextWaitKey'),
    wait: () => reached('wait'),
    nextChildKey: reached('nextChildKey'),
    child: () => reached('child'),
    awaitChild: () => reached('awaitChild'),
    compensateChild: () => reached('compensateChild'),
  }
}

interface Summary {
  readonly median: number
  readonly min: number
  readonly max: number
}

const percentile = (sorted: ReadonlyArray<number>, fraction: number) => sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] ?? 0

const summarise = (samples: ReadonlyArray<number>): Summary => {
  const sorted = [...samples].sort((left, right) => left - right)
  return { median: percentile(sorted, 0.5), min: sorted[0] ?? 0, max: sorted.at(-1) ?? 0 }
}

interface Run {
  readonly wallMs: number
  /** Milliseconds each read took, in the order they finished rather than the order they were called. */
  readonly readMs: ReadonlyArray<number>
  /** The call index of each commit, in commit order: the scheduler must keep it ascending. */
  readonly committed: ReadonlyArray<number>
  readonly bytes: ReadonlyArray<number>
}

/** One step of `calls` reads, at `concurrency`, through the scheduler the agent loop uses. */
const step = (options: { readonly file: string; readonly calls: number; readonly concurrency: number }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const readMs: Array<number> = []
    const committed: Array<number> = []
    const bytes: Array<number> = []
    const start = yield* Clock.currentTimeNanos
    yield* scheduleTools({
      calls: Array.from({ length: options.calls }, (_, index) => index),
      concurrency: options.concurrency,
      isRead: () => Effect.succeed(true),
      // The shape `toolStep` has: announce the activity, run the tool, then wait for the slot before committing.
      run: (_call, index, slot) =>
        Effect.gen(function* () {
          yield* slot.started
          const readStart = yield* Clock.currentTimeNanos
          const content = yield* fs.readFile(options.file)
          readMs.push(Number((yield* Clock.currentTimeNanos) - readStart) / 1e6)
          yield* slot.ready(false)
          committed.push(index)
          bytes.push(content.length)
        }),
    }).pipe(Effect.provideService(RunScope, journalFree()))
    const wallMs = Number((yield* Clock.currentTimeNanos) - start) / 1e6
    const expected = Array.from({ length: options.calls }, (_, index) => index)
    const outOfOrder = committed.some((index, at) => index !== at)
    if (outOfOrder) return yield* Effect.die(new Error(`the ${options.concurrency}-wide step committed out of call order: ${committed.join(', ')}`))
    if (committed.length !== expected.length) return yield* Effect.die(new Error(`the step committed ${committed.length} of ${expected.length} reads`))
    const size = bytes[0]
    if (bytes.some(count => count !== size)) return yield* Effect.die(new Error(`the reads returned different sizes: ${bytes.join(', ')}`))

    return { wallMs, readMs, committed, bytes } satisfies Run
  })

/** Linux's own load average; absent on macOS, where the run records it by hand instead. */
const loadAverage = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const status = yield* fs.readFileString('/proc/loadavg').pipe(Effect.option)

  return status._tag === 'Some' ? status.value.trim().split(' ').slice(0, 3).join(' ') : 'not recorded'
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const args = yield* (yield* Stdio.Stdio).args
  const rounds = Number(args[0] ?? 5)
  const calls = Number(args[1] ?? 10)
  const mebibytes = Number(args[2] ?? 4)
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-tool-batch-' })
  const file = `${dir}/read.txt`
  yield* fs.writeFileString(file, 'the quick brown fox jumps over the lazy dog\n'.repeat(Math.ceil((mebibytes * 1024 * 1024) / 45)))
  const size = Number((yield* fs.stat(file)).size)
  const before = yield* loadAverage

  // The same reads with no scheduler at all, which is what the serial step's own cost is measured against.
  const plain = Effect.gen(function* () {
    const start = yield* Clock.currentTimeNanos
    for (let call = 0; call < calls; call++) yield* fs.readFile(file)

    return Number((yield* Clock.currentTimeNanos) - start) / 1e6
  })

  // Alternated, matched: each round runs the serial step and then the batched one on the same warm file, so a spike in
  // machine load lands in both arms of its round rather than in one.
  const serial: Array<Run> = []
  const batched: Array<Run> = []
  const plains: Array<number> = []
  for (let round = 0; round < rounds; round++) {
    plains.push(yield* plain)
    serial.push(yield* step({ file, calls, concurrency: 1 }))
    batched.push(yield* step({ file, calls, concurrency: 8 }))
  }
  const after = yield* loadAverage

  const walls = (runs: ReadonlyArray<Run>) => summarise(runs.map(run => run.wallMs))
  const readTotals = (runs: ReadonlyArray<Run>) => summarise(runs.map(run => run.readMs.reduce((total, ms) => total + ms, 0)))
  const paired = summarise(serial.map((run, index) => run.wallMs - (batched[index]?.wallMs ?? Number.NaN)))
  const serialWalls = walls(serial)
  const batchedWalls = walls(batched)
  const serialReads = readTotals(serial)
  const batchedReads = readTotals(batched)
  const line = (name: string, summary: Summary, unit: string) =>
    `${name.padEnd(56)} median ${summary.median.toFixed(1).padStart(7)} ${unit}   min ${summary.min.toFixed(1).padStart(7)}   max ${summary.max.toFixed(1).padStart(7)}`
  yield* Console.log(`${rounds} rounds of ${calls} reads of a ${(size / 1024 / 1024).toFixed(1)} MiB file, load average ${before} before and ${after} after`)
  yield* Console.log(line('the same reads in a plain loop, no scheduler', summarise(plains), 'ms'))
  yield* Console.log(line('serial step (concurrency 1), wall', serialWalls, 'ms'))
  yield* Console.log(line('batched step (concurrency 8), wall', batchedWalls, 'ms'))
  yield* Console.log(line('serial step, the ten reads alone', serialReads, 'ms'))
  yield* Console.log(line('batched step, the ten reads alone', batchedReads, 'ms'))
  yield* Console.log(line('the batching win, paired per round', paired, 'ms'))
  const measured = serialReads.median / calls
  yield* Console.log(`one read of the file: ${measured.toFixed(2)} ms, so a serial step pays ${(measured * calls).toFixed(1)} ms of it`)
})

program.pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise)
