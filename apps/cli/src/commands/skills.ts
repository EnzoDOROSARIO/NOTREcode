import { skillsGet, skillsList } from '@maocode/skills/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

const list = (options: { readonly query?: string | undefined }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const skills = yield* kernel.invoke(skillsList, options.query === undefined ? {} : { query: options.query }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        skills,
        Effect.gen(function* () {
          if (skills.length === 0)
            return yield* out.line('no skills; install some with a pack (mao packs install <folder>) or add .agents/skills/<name>/SKILL.md')
          for (const skill of skills)
            yield* out.line(`${skill.name}  (${skill.origin}${skill.pack === null ? '' : `, pack ${skill.pack}`})  ${skill.description}`)
        }),
      )
    }),
  )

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

export const skills = { list, show }
