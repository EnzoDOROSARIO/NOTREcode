/**
 * `node --disable-warning=ExperimentalWarning poc/durability/bench.ts`
 * Journal append latency, durable activity vs plain invoke, and per-activity cost of the custom journal
 * vs effect/workflow (both end to end in a fresh process, both appending to a file).
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { contribute, defineOperation, definePlugin, makeKernel } from '@maocode/kernel'
import { Effect, Layer, Option, Schema } from 'effect'
import { type JournalOptions, openJournal } from './src/journal.ts'
import { RunLifecycle } from './src/run-machine.ts'
import type { WorkerMessage } from './src/worker-events.ts'

const scratch = () => mkdtempSync(join(tmpdir(), 'maocode-durability-bench-'))

/** The sqlite connection lives in the bench scope, not just while the journal opens. */
const journalIn = (options: JournalOptions = {}) =>
  Effect.flatMap(Layer.build(SqliteClient.layer({ filename: join(scratch(), 'journal.sqlite') })), context =>
    Effect.provideContext(openJournal(options), context),
  )

const percentiles = (samples: Array<number>) => {
  const sorted = [...samples].sort((left, right) => left - right)
  const at = (fraction: number) => (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0).toFixed(1)
  return `p50 ${at(0.5)} µs, p99 ${at(0.99)} µs (n=${sorted.length})`
}

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const start = process.hrtime.bigint()
    yield* effect
    return Number(process.hrtime.bigint() - start) / 1000
  })

const benchOp = defineOperation({
  id: 'bench.step',
  kind: 'mutation',
  input: Schema.Struct({ key: Schema.String }),
  output: Schema.Struct({ key: Schema.String }),
})
const benchPlugin = definePlugin({
  id: 'bench',
  version: '1.0.0',
  operations: [benchOp],
  setup: Effect.succeed([contribute(benchOp).impl({ name: 'echo', run: input => Effect.succeed({ key: input.key }) })]),
})
const encodeOutput = Schema.encodeEffect(Schema.fromJsonString(benchOp.output))

const iterations = 5000

const inProcess = Effect.gen(function* () {
  for (const synchronous of ['FULL', 'NORMAL'] as const) {
    const journal = yield* journalIn({ synchronous })
    yield* journal.createRun({ runId: 'run', input: '{}', snapshot: RunLifecycle.initial('run').persisted, planIdentity: 'x', planManifest: '[]' })
    const epoch = yield* journal.claim('run')
    const samples: Array<number> = []
    for (let index = 0; index < iterations; index++) {
      samples.push(yield* timed(journal.commitActivity({ runId: 'run', epoch, key: `k${index}`, result: '{"key":"x"}' })))
    }
    console.log(`journal append (synchronous=${synchronous}): ${percentiles(samples)}`)
  }

  const kernel = yield* makeKernel([benchPlugin])
  const journal = yield* journalIn()
  yield* journal.createRun({ runId: 'run', input: '{}', snapshot: RunLifecycle.initial('run').persisted, planIdentity: 'x', planManifest: '[]' })
  const epoch = yield* journal.claim('run')
  const durable = (key: string) =>
    Effect.gen(function* () {
      const committed = yield* journal.findActivity('run', key)
      if (Option.isSome(committed)) return committed.value
      const output = yield* kernel.invoke(benchOp, { key })
      const encoded = yield* encodeOutput(output)
      yield* journal.commitActivity({ runId: 'run', epoch, key, result: encoded })
      return encoded
    })
  for (let index = 0; index < 500; index++) yield* kernel.invoke(benchOp, { key: 'warm' })
  const plain: Array<number> = []
  const journaled: Array<number> = []
  const replayed: Array<number> = []
  for (let index = 0; index < iterations; index++) plain.push(yield* timed(kernel.invoke(benchOp, { key: `k${index}` })))
  for (let index = 0; index < iterations; index++) journaled.push(yield* timed(durable(`k${index}`)))
  for (let index = 0; index < iterations; index++) replayed.push(yield* timed(durable(`k${index}`)))
  console.log(`plain kernel.invoke: ${percentiles(plain)}`)
  console.log(`durable activity, first run (lookup + invoke + encode + fenced commit): ${percentiles(journaled)}`)
  console.log(`durable activity, replay (lookup + skip): ${percentiles(replayed)}`)
}).pipe(Effect.scoped)

await Effect.runPromise(inProcess)

/** Workers read one JSON command per stdin line and exit once every command settled. */
const processMillis = (worker: string, command: WorkerMessage) => {
  const start = process.hrtime.bigint()
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', worker], {
    input: `${JSON.stringify({ id: 'bench', ...command })}\n`,
    stdio: ['pipe', 'ignore', 'ignore'],
  })
  return Number(process.hrtime.bigint() - start) / 1e6
}

const steps = (count: number) => Array.from({ length: count }, (_, index) => `s${index}`)
const perActivity = (label: string, run: (count: number) => number) => {
  const small = Math.min(run(1), run(1), run(1))
  const large = Math.min(run(201), run(201), run(201))
  console.log(
    `${label}: 1 activity ${small.toFixed(0)} ms/process, 201 activities ${large.toFixed(0)} ms, ≈${((large - small) / 200).toFixed(2)} ms per extra activity`,
  )
}

perActivity('custom journal (runs.start, end to end)', count => {
  const dir = scratch()
  return processMillis(join(import.meta.dirname, 'src/run-worker.ts'), {
    db: join(dir, 'j.sqlite'),
    command: 'start',
    prompt: steps(count).join(','),
    file: join(dir, 'out.txt'),
  })
})
perActivity('effect/workflow ClusterWorkflowEngine + SingleRunner + sqlite', count => {
  const dir = scratch()
  return processMillis(join(import.meta.dirname, 'src/workflow-spike/workflow-worker.ts'), {
    db: join(dir, 'w.sqlite'),
    steps: steps(count),
    file: join(dir, 'out.txt'),
  })
})
