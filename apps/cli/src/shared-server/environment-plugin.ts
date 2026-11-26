import { contribute, CurrentInvocation, definePlugin } from '@maocode/kernel'
import { shellEnvironment } from '@maocode/tools-core/contracts'
import { Effect, Option, Schema } from 'effect'
import { SharedServerEnvironment } from './sessions.ts'

/**
 * Defensive only: the default `shell.environment` implementation ships with the tools-core plugin, so a profile that
 * reaches this has no fallback at all. A defect, not a typed failure, because the contract has no error channel.
 */
class MissingDefaultEnvironment extends Schema.TaggedError<MissingDefaultEnvironment>()('MissingDefaultEnvironment', {
  operationId: Schema.String,
  hint: Schema.String,
}) {}

/**
 * The shared server boots one runtime per project and serves every terminal attached to it, so the environment a tool
 * starts from belongs to the calling thread, never to the process and never to another terminal:
 *
 * 1. a thread bound to a session gets that terminal's environment;
 * 2. a thread in a project a session booted gets that project's environment, which is the allowlist subset and never a
 *    terminal's full environment;
 * 3. anything else keeps the previous implementation, this process's environment: the daemon's allowlist.
 *
 * An implementation, not an `around`: the plan must show which of the three answered, and `previous` is the default that
 * reports this process's environment, so nothing is copied from a session that does not describe the calling thread.
 */
export const environmentPlugin = definePlugin({
  id: 'shared-server-environment',
  version: '1.0.0',
  setup: Effect.gen(function* () {
    const sessions = yield* SharedServerEnvironment
    const session = contribute(shellEnvironment).impl({
      name: 'session-environment',
      strength: 'normal',
      run: (_input, previous) =>
        Effect.gen(function* () {
          const invocation = yield* CurrentInvocation
          const bound = sessions.envFor(invocation.scope.thread)
          if (Option.isSome(bound)) return { env: bound.value }
          const project = sessions.projectEnv(invocation.scope.project)
          if (Option.isSome(project)) return { env: project.value }
          if (Option.isSome(previous)) return yield* previous.value({})
          return yield* Effect.die(
            new MissingDefaultEnvironment({
              operationId: 'shell.environment',
              hint: 'Load the tools-core plugin in this runtime: it contributes the default shell environment.',
            }),
          )
        }),
    })
    return [session]
  }),
})
