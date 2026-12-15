import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Option } from 'effect'

/** Whether a plugin loaded the operation: a missing plugin means the caller skips what it would have contributed. */
export const registered = Effect.fn('agent-loop registered')(function* (operationId: string) {
  const kernel = yield* Kernel

  return Option.isSome(yield* Effect.option(kernel.operation(operationId)))
})
