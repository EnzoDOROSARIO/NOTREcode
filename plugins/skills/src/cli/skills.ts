import { Caller, defineCliCommand, Output, render } from '@notrecode/cli-plugin'
import { Effect, Schema } from 'effect'
import { skillsGet } from '../contracts.ts'

/**
 * `notre skills show`: the instructions (SKILL.md's body) then the other files' text with `--files`. A plain render spec
 * cannot drop SKILL.md from `contents` (it is already printed as the instructions), so the module renders it.
 */
export const show = defineCliCommand({
  args: Schema.Struct({ name: Schema.String.annotate({ description: 'A skill (`notre skills list`).' }) }),
  flags: Schema.Struct({ files: Schema.optionalKey(Schema.Boolean.annotate({ description: "Print every file's text too." })) }),
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const skill = yield* caller.invoke(skillsGet, { name: args.name, files: flags.files === true })
      yield* render(
        skill,
        Effect.gen(function* () {
          yield* out.line(`${skill.name}  (${skill.origin})  ${skill.path}`)
          yield* out.line(`files: ${skill.files.join(', ')}`)
          yield* out.line('')
          yield* out.line(skill.instructions)
          for (const [file, text] of Object.entries(skill.contents ?? {})) {
            if (file === 'SKILL.md') continue
            yield* out.line(`\n--- ${file}\n${text}`)
          }
        }),
      )
    }),
})
