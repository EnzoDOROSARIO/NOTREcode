import { type AnyOperation, type KernelShape, OperationDenied, type Participant, type WireError } from '@maocode/kernel'
import { Effect } from 'effect'

/**
 * Which operations a server serves. `invokeEncoded` reaches every registered operation, so each server names its own
 * set: a list of operation ids, or a predicate over the operation and the authenticated participant. Nothing else is
 * reachable.
 */
export type Exposure = ReadonlyArray<string> | ((operation: AnyOperation, participant: Participant) => boolean)

const notExposed = (operationId: string) =>
  new OperationDenied({
    operationId,
    by: 'transport',
    reason: `${operationId} is not exposed by this server`,
    hint: `Add ${operationId} to server.expose in the installation's config.json, or call it in-process.`,
  })

/** Checked on every call against the current generation, so a predicate sees operations added by a reload. */
export const ensureExposed = (options: {
  readonly kernel: KernelShape
  readonly exposure: Exposure
  readonly operationId: string
  readonly participant: Participant
}): Effect.Effect<void, WireError> => {
  const exposure = options.exposure
  if (typeof exposure !== 'function') return exposure.includes(options.operationId) ? Effect.void : Effect.fail(notExposed(options.operationId))
  // An unknown operation is reported like an unexposed one, so a caller cannot probe which operations exist.
  return options.kernel.operation(options.operationId).pipe(
    Effect.catchTag('ResolutionError', () => Effect.fail(notExposed(options.operationId))),
    Effect.flatMap(operation => (exposure(operation, options.participant) ? Effect.void : Effect.fail(notExposed(options.operationId)))),
  )
}
