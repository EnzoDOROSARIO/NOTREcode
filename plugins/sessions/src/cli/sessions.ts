import { Caller, defineCliCommand, Output, render } from '@notrecode/cli-plugin'
import { Effect, Schema } from 'effect'
import { SessionSource, sessionsEnable } from '../contracts.ts'

/** `notre sessions enable`: `--off` inverts the operation's `enabled`, a spelling a generated command cannot express. */
export const enable = defineCliCommand({
  args: Schema.Struct({ source: SessionSource.annotate({ description: 'claude | codex | opencode | pi | notrecode.' }) }),
  flags: Schema.Struct({
    off: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Disable the source and drop its sessions from the index.' })),
  }),
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const status = yield* caller.invoke(sessionsEnable, { source: args.source, enabled: flags.off !== true })
      yield* render(
        status,
        out.line(`${status.source}\t${status.enabled ? 'enabled' : 'disabled'}${status.enabled ? '' : ' (its sessions were dropped from the index)'}`),
      )
      yield* out.status(status.hint)
    }),
})
