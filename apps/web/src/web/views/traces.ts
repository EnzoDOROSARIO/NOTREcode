import { RunInspection, TraceDetail, TraceSummary } from '@maocode/observability/traces-schemas'
import { Effect, Schema } from 'effect'
import { Command } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { placeable } from './lazy-bundle.ts'

export const Model = Schema.Struct({
  /** `off` while the tracing plugin is not loaded (its operations are missing): turning it on is one click. */
  available: Schema.Literals(['loading', 'off', 'on']),
  traces: Schema.Array(TraceSummary),
  /** The open trace's span tree, or the run inspection; one detail at a time. */
  selected: Schema.NullOr(TraceDetail),
  inspection: Schema.NullOr(RunInspection),
  runId: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Refresh: {},
  Loaded: { traces: Schema.Array(TraceSummary) },
  Off: {},
  Failed: { message: Schema.String },
  Opened: { traceId: Schema.String },
  ReceivedTrace: { trace: TraceDetail },
  RunTyped: { value: Schema.String },
  Inspected: {},
  ReceivedInspection: { inspection: RunInspection },
  Closed: {},
  TurnedOn: {},
  StartThread: {},
})
export type Message = typeof Message.Type

/** What Settings › Traces tells the shell: its empty list's "Start a thread" opens a new-thread page. */
export const StartedThread = Schema.TaggedStruct('StartedThread', {})
export type TracesOut = typeof StartedThread.Type

/** The newest traces; a missing `traces.list` means the tracing plugin is off. The contract loads with the call, not the page. */
export const load = Effect.promise(() => import('@maocode/observability/traces')).pipe(
  Effect.flatMap(contracts => KernelClient.use(client => client.invoke(contracts.tracesList, { limit: 50 }))),
  Effect.map(result => Message.Loaded({ traces: result.traces })),
  // The server reports an operation no loaded plugin serves like an unexposed one (so callers cannot probe): tracing is off.
  Effect.catch(error => {
    const description = describeError(error)
    return Effect.succeed(
      description.startsWith('ResolutionError') || (description.startsWith('OperationDenied') && description.includes('traces.list'))
        ? Message.Off()
        : Message.Failed({ message: description }),
    )
  }),
)

export const Load = Command.define('LoadTraces', { messages: [Message.Loaded, Message.Off, Message.Failed], execute: load })

/**
 * Settings › Traces: the local trace store (`traces.list`, `traces.get`) as a list and a span waterfall, and the run
 * inspector (`runs.inspect`). Its update and view load with the settings chunk (`traces-body.ts`).
 */
export const Traces = placeable(
  Bundle.lazy(
    {
      name: 'Traces',
      Model,
      Message,
      init: () => ({
        model: { available: 'loading', traces: [], selected: null, inspection: null, runId: '', busy: false, error: '' },
        commands: [Load()],
      }),
    },
    () => import('./traces-body.ts').then(chunk => chunk.body),
  ),
)

export type TracesModel = Model
