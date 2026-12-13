import { Effect, Schema } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { bisectLanding } from './landing.ts'

class LandingCommandFailed extends Schema.TaggedError<LandingCommandFailed>()('LandingCommandFailed', {
  phase: Schema.String,
  code: Schema.Number,
}) {}

type Command = readonly [string, ...string[]]

export const landBatches = (options: {
  readonly cwd: string
  readonly members: readonly string[]
  readonly stage: Command
  readonly gate: Command
  readonly push: Command
  readonly fetch: Command
}) => {
  const run = Effect.fn('fleet.command')(function* (command: Command, members: readonly string[] = []) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

    return Number(yield* spawner.exitCode(ChildProcess.make(command[0], [...command.slice(1), ...members], { cwd: options.cwd, stdin: 'ignore' })))
  })
  return bisectLanding({
    members: options.members,
    attempt: Effect.fn('fleet.attempt')(function* (members) {
      for (let retry = 0; retry <= 3; retry++) {
        const staged = yield* run(options.stage, members)
        if (staged !== 0) return yield* new LandingCommandFailed({ phase: 'stage', code: staged })
        if ((yield* run(options.gate)) !== 0) return 'failed' as const
        const pushed = yield* run(options.push)
        if (pushed === 0) return 'pushed' as const
        if (retry === 3) return yield* new LandingCommandFailed({ phase: 'push', code: pushed })
        const fetched = yield* run(options.fetch)
        if (fetched !== 0) return yield* new LandingCommandFailed({ phase: 'fetch', code: fetched })
      }

      return 'failed' as const
    }),
  })
}
