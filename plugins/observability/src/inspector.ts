import { Kernel } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { decisionsRecent, usageReport } from './contracts.ts'
import type { TraceListQuery } from './trace-store.ts'
import { InspectorEvent, type RunInspection, type TraceDetail, type TraceNotFound, type TraceStoreError, type TraceSummary } from './traces-contracts.ts'

/** The fields of `runs.get` the inspector shows; decoded loosely so the runs plugin stays an optional peer. */
const RunFields = Schema.Struct({
  runId: Schema.String,
  kind: Schema.String,
  state: Schema.String,
  reason: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  pin: Schema.optionalKey(Schema.Struct({ identity: Schema.String })),
})

const Timeline = Schema.Struct({ duration: Schema.String, entries: Schema.Array(InspectorEvent) })

const decodeRun = Schema.decodeUnknownEffect(RunFields)
const decodeTimeline = Schema.decodeUnknownEffect(Timeline)

const why = (what: string) => (error: { readonly message: string }) => Effect.succeed({ ok: false as const, missing: `${what}: ${error.message}` })

/**
 * A peer the kernel cannot resolve is not in this boot, so name the plugin to turn on rather than the kernel's error
 * class; a peer that failed for a real reason keeps its own message.
 */
const unavailable = (input: {
  readonly operation: string
  readonly plugin: string
  readonly error: { readonly _tag: string; readonly message: string }
}): string =>
  input.error._tag === 'ResolutionError' ? `${input.plugin} is off: mao plugins enable ${input.plugin}` : `${input.operation}: ${input.error.message}`

/**
 * `runs.inspect`: one run joined across the plugins that know about it, each read through the kernel, so a missing
 * peer (runs, decisions, usage) shows up in `missing` instead of failing the whole view.
 */
export const inspectRun = (options: {
  readonly runId: string
  readonly list: (query: TraceListQuery) => Effect.Effect<ReadonlyArray<TraceSummary>, TraceStoreError>
  readonly get: (traceId: string) => Effect.Effect<TraceDetail, TraceStoreError | TraceNotFound>
}): Effect.Effect<RunInspection, TraceStoreError, Kernel> =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const missing: Array<string> = []
    const run = yield* kernel.invokeEncoded('runs.get', { runId: options.runId }).pipe(
      Effect.flatMap(decodeRun),
      Effect.map(value => ({ ok: true as const, value })),
      Effect.catch(why('runs.get')),
    )
    if (!run.ok) missing.push(run.missing)
    const timeline = yield* kernel.invokeEncoded('runs.timeline', { runId: options.runId }).pipe(
      Effect.flatMap(decodeTimeline),
      Effect.catch(error =>
        Effect.as(
          Effect.sync(() => missing.push(unavailable({ operation: 'runs.timeline', plugin: 'runs', error }))),
          undefined,
        ),
      ),
    )
    const summaries = yield* options.list({ runId: options.runId, limit: 50 })
    const traces = yield* Effect.forEach(summaries.toReversed(), summary =>
      options.get(summary.traceId).pipe(Effect.catchTag('TraceNotFound', () => Effect.succeed(undefined))),
    ).pipe(Effect.map(found => found.filter(trace => trace !== undefined)))
    const correlations = new Set(traces.flatMap(trace => trace.tree.flatMap(span => span.attributes['correlation.id'] ?? [])))
    const decisions = yield* kernel.invoke(decisionsRecent, { limit: 256 }).pipe(
      Effect.map(result => result.entries.filter(entry => correlations.has(entry.correlationId))),
      Effect.catch(error =>
        Effect.as(
          Effect.sync(() => missing.push(unavailable({ operation: 'decisions.recent', plugin: 'decisions', error }))),
          [],
        ),
      ),
    )
    const thread = run.ok ? run.value.threadId : null
    const usage =
      !run.ok || thread === null
        ? null
        : yield* kernel.invoke(usageReport, { groupBy: 'model', thread, from: run.value.createdAt, to: run.value.updatedAt + 1 }).pipe(
            Effect.map(report => report.groups),
            Effect.catch(error =>
              Effect.as(
                Effect.sync(() => missing.push(unavailable({ operation: 'usage.report', plugin: 'usage', error }))),
                null,
              ),
            ),
          )
    return {
      run: run.ok
        ? {
            runId: run.value.runId,
            kind: run.value.kind,
            state: run.value.state,
            reason: run.value.reason,
            threadId: run.value.threadId,
            createdAt: Math.max(0, Math.round(run.value.createdAt)),
            updatedAt: Math.max(0, Math.round(run.value.updatedAt)),
            planIdentity: run.value.pin?.identity ?? null,
          }
        : { runId: options.runId, kind: 'unknown', state: 'unknown', reason: null, threadId: null, createdAt: 0, updatedAt: 0, planIdentity: null },
      duration: timeline?.duration ?? null,
      timeline: timeline?.entries ?? [],
      traces,
      decisions,
      usage,
      missing,
    }
  })
