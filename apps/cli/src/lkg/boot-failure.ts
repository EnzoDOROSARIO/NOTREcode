import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host } from '@notrecode/host'
import { Cause, Console, Effect } from 'effect'
import { recoverFromBootFailure } from './launcher.ts'

/** The process-level side of `recoverFromBootFailure`: its own platform layer, since the CLI's never came up. */
export const handleBootFailure = (error: unknown) =>
  Effect.runFork(
    Effect.gen(function* () {
      const host = yield* Host
      const code = yield* recoverFromBootFailure(error).pipe(
        Effect.catchCause(cause =>
          Effect.as(Console.error(`hint: the last-known-good store could not be read (${Cause.pretty(cause)}); run notre-lkg <same arguments>`), 1),
        ),
      )
      yield* host.setExitCode(code)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
