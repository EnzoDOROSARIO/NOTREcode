import type { Kernel } from '@notrecode/kernel/kernel-service'
import { resolveSetting } from '@notrecode/runtime-contracts/config-resolve'
import { Effect, Option, Schema } from 'effect'

/**
 * Whether a thread is marked to go first in the line for a slot (`runs.goesFirst`), from its own settings alone. The
 * plugin's entry hands it to `runsPlugin`, so a test that loads the run engine does not load the settings with it (G15).
 */
export const goesFirst = (threadId: string): Effect.Effect<boolean, never, Kernel> =>
  resolveSetting({ key: 'runs.goesFirst', threadId, schema: Schema.Boolean, threadOnly: true }).pipe(Effect.map(Option.getOrElse(() => false)))
