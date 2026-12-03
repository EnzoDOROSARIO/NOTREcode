import { contributeEach, type EachContribution, KernelHandle } from '@maocode/kernel'
import { messagesList } from '@maocode/threads/contracts'
import { Effect, Option } from 'effect'
import type { SkillDetail } from './contracts.ts'

/**
 * DSH's `/skill`: a person's message that starts with `/<skill name>` loads that skill into the thread's turns. The skill's
 * instructions reach the model as a `skill-loaded` runtime context entry (`agent.context.inject`), which the agent loop
 * posts once per thread and keeps while the invocation is in the thread's recent history.
 */

/** The skill a message's text names, `/review-pr the auth change` → `review-pr`; nothing when it starts otherwise. */
const invokedSkill = (text: string): string | undefined => /^\/([a-z0-9][\w.-]*)(?:\s|$)/iu.exec(text.trimStart())?.[1]

/** The most skills one thread carries in its context at once: the newest invocations win. */
const maxLoaded = 5

interface SkillLoaded {
  readonly kind: 'skill-loaded'
  readonly key: string
  readonly text: string
  readonly source: string
}

const injectionOperationId = 'agent.context.inject'

export const slashSkills = Effect.fn('skills slash')(function* (get: (input: { readonly name: string }) => Effect.Effect<SkillDetail, unknown>) {
  const handle = yield* KernelHandle

  const loaded = (threadId: string) =>
    Effect.gen(function* () {
      const kernel = yield* handle.ready
      const page = yield* kernel.invoke(messagesList, { thread: threadId, order: 'desc', limit: 200 })
      const names = [
        ...new Set(
          page.messages.flatMap(message =>
            message.author.kind !== 'human'
              ? []
              : message.parts.flatMap(part => {
                  const name = part._tag === 'Text' ? invokedSkill(part.text) : undefined
                  return name === undefined ? [] : [name]
                }),
          ),
        ),
      ].slice(0, maxLoaded)
      const skills = yield* Effect.forEach(names, name => Effect.option(get({ name })))
      return skills.flatMap((skill): ReadonlyArray<SkillLoaded> =>
        Option.isNone(skill)
          ? []
          : [
              {
                kind: 'skill-loaded',
                key: skill.value.name,
                source: '@maocode/skills',
                text: `The person invoked /${skill.value.name}. Follow it:\n\n${skill.value.instructions}`,
              },
            ],
      )
    }).pipe(Effect.orElseSucceed((): ReadonlyArray<SkillLoaded> => []))

  const contributions: ReadonlyArray<EachContribution> = [
    // The agent loop is another plugin: its seam is selected by id, so skills loads without it (no cycle).
    contributeEach({
      select: operation => operation.id === injectionOperationId,
      build: () => ({
        phase: 'finalize',
        name: 'slash-skills',
        map: (collected: ReadonlyArray<SkillLoaded>, input: { readonly threadId: string }) =>
          Effect.map(loaded(input.threadId), found => [...collected, ...found]),
      }),
    }),
  ]
  return contributions
})
