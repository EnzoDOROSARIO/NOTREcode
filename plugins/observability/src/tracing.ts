import { contributeEach, CurrentInvocation, CurrentPin, definePlugin, principalOf } from '@maocode/kernel'
import { Context, Effect, Stream, Tracer } from 'effect'

/** A type alias, not an interface, so it stays assignable to Effect's `Record<string, unknown>` span attributes. */
type OperationSpanAttributes = {
  'operation.id': string
  'participant.id': string
  'participant.kind': string
  'correlation.id': string
  /** The person at the root of the chain a delegated participant acts for; absent when it acts for nobody. */
  'principal.id'?: string
  'scope.thread'?: string
  'scope.project'?: string
  /** The content address of the pinned plugin set that served a durable run. */
  'plan.identity'?: string
  /** The run a mutation acts on (its input's `runId`), so `runs.inspect` finds the calls that drove it. */
  'run.id'?: string
}

const runIdOf = (input: unknown) => {
  if (typeof input !== 'object' || input === null || !('runId' in input)) return undefined
  return typeof input.runId === 'string' ? input.runId : undefined
}

/** One context read gives the caller and, for a durable run, the pinned plan identity that served it. */
const attributesOf = (operation: { readonly id: string; readonly kind: string }, context: Context.Context<never>, input: unknown) => {
  const invocation = Context.get(context, CurrentInvocation)
  const pin = Context.get(context, CurrentPin)
  const attributes: OperationSpanAttributes = {
    'operation.id': operation.id,
    'participant.id': invocation.participant.id,
    'participant.kind': invocation.participant.kind,
    'correlation.id': invocation.correlationId,
  }
  if (invocation.scope.thread) attributes['scope.thread'] = invocation.scope.thread
  if (invocation.scope.project) attributes['scope.project'] = invocation.scope.project
  if (invocation.participant.onBehalfOf !== undefined) attributes['principal.id'] = principalOf(invocation.participant).id
  if (pin) attributes['plan.identity'] = pin.identity
  // Reads (`runs.get`, `runs.inspect`, `runs.watch`) look at a run without driving it.
  const runId = operation.kind === 'mutation' ? runIdOf(input) : undefined
  if (runId !== undefined) attributes['run.id'] = runId
  return attributes
}

/**
 * The `around` contribution: with `tracer`, spans go to it (and nested work too); without, to the caller's `Tracer`.
 * `skip` names operations whose calls are not traced at all: reading the trace store must not write to it, or a page
 * that refreshes `traces.list` fills the newest window with the watcher and pushes out the work it looks for.
 */
export const spanContribution = (tracer: Tracer.Tracer | undefined, skip: ReadonlyArray<string> = []) =>
  contributeEach({
    select: operation => !skip.includes(operation.id),
    build: operation => ({
      phase: 'around',
      name: 'span',
      band: 'outermost',
      wrap: next => input => {
        const run = next(input)
        const name = `op ${operation.id}`
        if (Effect.isEffect(run)) {
          const traced = Effect.flatMap(Effect.context<never>(), context => Effect.withSpan(run, name, { attributes: attributesOf(operation, context, input) }))
          return tracer === undefined ? traced : Effect.withTracer(traced, tracer)
        }
        const traced = Stream.unwrap(
          Effect.map(Effect.context<never>(), context => Stream.withSpan(run, name, { attributes: attributesOf(operation, context, input) })),
        )
        return tracer === undefined ? traced : Stream.provideService(traced, Tracer.Tracer, tracer)
      },
    }),
  })

/** Spans only, to whatever `Tracer` the caller provides: no store, no exporter, no operations. */
export const tracingPlugin = definePlugin({ id: 'tracing', version: '1.0.0', setup: Effect.succeed([spanContribution(undefined)]) })
