import { contributeEach, CurrentInvocation, definePlugin, type Invocation } from '@maocode/kernel'
import { Effect, Stream } from 'effect'

const attributesOf = (operationId: string, invocation: Invocation) => ({
  'operation.id': operationId,
  'participant.id': invocation.participant.id,
  'participant.kind': invocation.participant.kind,
  'correlation.id': invocation.correlationId,
  ...(invocation.scope.thread ? { 'scope.thread': invocation.scope.thread } : {}),
  ...(invocation.scope.project ? { 'scope.project': invocation.scope.project } : {}),
})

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
            return Effect.flatMap(Effect.service(CurrentInvocation), invocation =>
              Effect.withSpan(run, name, { attributes: attributesOf(operation.id, invocation) }),
            )
          }
          return Stream.unwrap(
            Effect.map(Effect.service(CurrentInvocation), invocation => Stream.withSpan(run, name, { attributes: attributesOf(operation.id, invocation) })),
          )
        },
      }),
    }),
  ]),
})
