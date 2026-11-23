import { contributeEach, CurrentInvocation, CurrentPin, definePlugin } from '@maocode/kernel'
import { Context, Effect, Stream } from 'effect'

/** One context read gives the caller and, for a durable run, the pinned plan identity that served it. */
const attributesOf = (operationId: string, context: Context.Context<never>) => {
  const invocation = Context.get(context, CurrentInvocation)
  const pin = Context.get(context, CurrentPin)
  return {
    'operation.id': operationId,
    'participant.id': invocation.participant.id,
    'participant.kind': invocation.participant.kind,
    'correlation.id': invocation.correlationId,
    ...(invocation.scope.thread ? { 'scope.thread': invocation.scope.thread } : {}),
    ...(invocation.scope.project ? { 'scope.project': invocation.scope.project } : {}),
    ...(pin ? { 'plan.identity': pin.identity } : {}),
  }
}

/**
 * Tracing is a plugin, not a kernel feature: one cross-cutting `around` contribution wraps every operation in a span
 * carrying who called it and in which scope. Without this plugin, operations pay no tracing cost at all.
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
