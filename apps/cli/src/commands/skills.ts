import { skillsGet } from '@maocode/skills/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

const show = (options: { readonly name: string; readonly files: boolean }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const skill = yield* kernel.invoke(skillsGet, { name: options.name, files: options.files }).pipe(Effect.mapError(cliErrors.renderError))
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
  )

export const skills = { show }
