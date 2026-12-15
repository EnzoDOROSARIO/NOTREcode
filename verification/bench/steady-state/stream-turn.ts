import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { connectLocal } from '../../../packages/sdk/src/index.ts'

/**
 * The long-turn bench: one runtime on a file home (SQLite, the bus over `bus_events`), R scripted agent runs of S model
 * calls each, every call streaming D text deltas and a `memory_search` tool call, with W subscribers reading `agent.events` for the
 * thread. It reports the wall time of each run and the deltas per second the subscribers received.
 *
 *   node verification/bench/steady-state/stream-turn.ts [--steps 40] [--deltas 50] [--subscribers 5] [--runs 3] [--json]
 *
 * Wall time on a shared machine is noisy: pin it (`taskset -c 12-15`), compare medians of several runs, and record the
 * load. This is a bench, not a test: it never asserts on time.
 */

class StreamTurnFailed extends Schema.TaggedError<StreamTurnFailed>()('StreamTurnFailed', { message: Schema.String, hint: Schema.String }) {}

interface Options {
  readonly steps: number
  readonly deltas: number
  readonly subscribers: number
  readonly runs: number
  readonly json: boolean
}

const parse = (args: ReadonlyArray<string>): Options => {
  /**
   * A count the flag names, or the fallback. `minimum` is 1 everywhere but `--subscribers`, where 0 is a setting: the
   * control run that measures the same turn with no fan-out.
   */
  const value = (flag: string, fallback: number, minimum = 1) => {
    const index = args.indexOf(flag)
    const parsed = Number(index === -1 ? undefined : args[index + 1])
    return Number.isInteger(parsed) && parsed >= minimum ? parsed : fallback
  }
  return {
    steps: value('--steps', 40),
    deltas: value('--deltas', 50),
    subscribers: value('--subscribers', 5, 0),
    runs: value('--runs', 3),
    json: args.includes('--json'),
  }
}

const stepOf = (options: Options, last: boolean) => {
  const text = Array.from({ length: options.deltas }, (_, index) => `w${index} `)
  const usage = { inputTokens: 100, outputTokens: options.deltas }
  if (last) return { text, usage }
  return { text, toolCalls: [{ name: 'memory_search', params: { query: 'bench' } }], usage }
}

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

const failed = (what: string) => (error: unknown) =>
  new StreamTurnFailed({
    message: `${what}: ${String(error)}`,
    hint: 'Run `node verification/bench/steady-state/stream-turn.ts --runs 1` by hand to see the failure.',
  })

/**
 * What one element of `agent.events` carried. The operation delivers `Delivery` values — `{_tag: 'Delivery', cursor,
 * event}` — and a subscriber that fell behind a pruned offset gets one `Lagged` instead of the events it missed; over
 * the SDK's string address every element is the encoded JSON of that, so the tag inside the delivery is what tells a
 * streamed delta from a tool call.
 */
export const deliveredTag = (element: Schema.Json): string | undefined => {
  if (typeof element !== 'object' || element === null || Array.isArray(element) || !('_tag' in element)) return undefined
  if (element._tag !== 'Delivery') return typeof element._tag === 'string' ? element._tag : undefined
  const event = element.event
  if (typeof event !== 'object' || event === null || Array.isArray(event) || !('_tag' in event)) return undefined
  return typeof event._tag === 'string' ? event._tag : undefined
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const options = parse(yield* (yield* Stdio.Stdio).args)
  const root = yield* fs.makeTempDirectory({ prefix: 'notrecode-stream-turn-' })
  const script = Array.from({ length: options.runs }, () =>
    Array.from({ length: options.steps }, (_, step) => stepOf(options, step === options.steps - 1)),
  ).flat()
  const client = connectLocal({ home: path.join(root, 'home'), project: null, scripted: script })
  const expectedPerSubscriber = options.steps * options.deltas
  const rows: Array<{
    readonly run: number
    readonly ms: number
    readonly deltasPerSecond: number
    readonly received: number
    readonly lagged: number
    readonly expected: number
  }> = []

  yield* Effect.ensuring(
    Effect.gen(function* () {
      for (let run = 0; run < options.runs; run++) {
        const thread = yield* Effect.tryPromise({ try: () => client.threads.create({ title: `stream ${run}` }), catch: failed('threads.create') })
        let received = 0
        let lagged = 0
        const controller = new AbortController()
        const subscribers = Array.from({ length: options.subscribers }, async () => {
          for await (const element of client.stream('agent.events', { threadId: thread.id })) {
            if (controller.signal.aborted) return
            const tag = deliveredTag(element)
            if (tag === 'Lagged') lagged++
            else if (tag === 'TextDelta') received++
          }
        })
        const started = performance.now()
        const result = yield* Effect.tryPromise({ try: () => client.chat(thread.id, `long run ${run}`), catch: failed(`run ${run}`) })
        if (result.state !== 'completed') return yield* failed(`run ${run}`)(`ended ${result.state}`)
        const ms = performance.now() - started
        controller.abort()
        void Promise.allSettled(subscribers)
        rows.push({
          run,
          ms: Math.round(ms),
          deltasPerSecond: Math.round((options.steps * options.deltas) / (ms / 1000)),
          received,
          lagged,
          expected: expectedPerSubscriber * options.subscribers,
        })
      }
    }),
    Effect.promise(() => client.close()).pipe(Effect.ignore),
  )
  yield* fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)
  const report = { row: 'STREAM1', ...options, json: undefined, medianMs: median(rows.map(row => row.ms)), runs: rows }
  yield* Console.log(JSON.stringify(report))
  if (!options.json)
    yield* Console.error(
      `stream turn · ${options.runs} runs × ${options.steps} model calls × ${options.deltas} deltas, ${options.subscribers} subscribers · median ${report.medianMs} ms (${rows.map(row => row.ms).join(', ')}) · deltas received ${rows.map(row => `${row.received}/${row.expected}`).join(', ')}${rows.some(row => row.lagged > 0) ? ` · lagged ${rows.map(row => row.lagged).join(', ')}` : ''}`,
    )
})

await Effect.runPromise(
  program.pipe(
    Effect.catchTag('StreamTurnFailed', error => Console.error(`${error.message}\n${error.hint}`)),
    Effect.provide(NodeServices.layer),
  ),
)
