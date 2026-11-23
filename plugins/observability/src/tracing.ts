import { contributeEach, CurrentInvocation, CurrentPin, definePlugin } from '@maocode/kernel'
import { Context, Effect, Stream } from 'effect'

/** A type alias, not an interface, so it stays assignable to Effect's `Record<string, unknown>` span attributes. */
type OperationSpanAttributes = {
  'operation.id': string
  'participant.id': string
  'participant.kind': string
  'correlation.id': string
  'scope.thread'?: string
  'scope.project'?: string
  /** The content address of the pinned plugin set that served a durable run. */
  'plan.identity'?: string
}

/** One context read gives the caller and, for a durable run, the pinned plan identity that served it. */
const attributesOf = (operationId: string, context: Context.Context<never>) => {
  const invocation = Context.get(context, CurrentInvocation)
  const pin = Context.get(context, CurrentPin)
  const attributes: OperationSpanAttributes = {
    'operation.id': operationId,
    'participant.id': invocation.participant.id,
    'participant.kind': invocation.participant.kind,
    'correlation.id': invocation.correlationId,
  }
  if (invocation.scope.thread) attributes['scope.thread'] = invocation.scope.thread
  if (invocation.scope.project) attributes['scope.project'] = invocation.scope.project
  if (pin) attributes['plan.identity'] = pin.identity
  return attributes
}

/**
 * Tracing is a plugin, not a kernel feature: one cross-cutting `around` contribution wraps every operation in an
 * `op <id>` span with who called it, in which scope and on which pinned plan. Without this plugin, operations compile
 * to their implementation and pay nothing. Spans go to whatever `Tracer` the caller provides (see `exportingTracer`).
 */
export const tracingPlugin = definePlugin({
  id: 'tracing',
  version: '1.0.0',
  setup: Effect.succeed([
    contributeEach({
      select: () => true,
      build: operation => ({
        phase: 'around',
        name: 'span',
        band: 'outermost',
        wrap: next => input => {
          const run = next(input)
          const name = `op ${operation.id}`
          if (Effect.isEffect(run)) {
            return Effect.flatMap(Effect.context<never>(), context => Effect.withSpan(run, name, { attributes: attributesOf(operation.id, context) }))
          }
          return Stream.unwrap(Effect.map(Effect.context<never>(), context => Stream.withSpan(run, name, { attributes: attributesOf(operation.id, context) })))
        },
      }),
    }),
  ]),
})
