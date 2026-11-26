import { skillsGet } from '@maocode/skills/contracts'
import { Effect } from 'effect'
import { withCaller } from '../caller.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

const show = (options: { readonly name: string; readonly files: boolean }, target: RemoteTarget) =>
  withCaller(target, {}, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const skill = yield* caller.invoke(skillsGet, { name: options.name, files: options.files })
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
