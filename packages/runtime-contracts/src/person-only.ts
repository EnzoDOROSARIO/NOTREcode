import { contributeEach, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'

/**
 * Refuses an operation marked `personOnly` to every caller that is not a person, with the step the mark names. One
 * contribution of the core plugin for all of them: a mark is enough, and no plugin that implements one can leave it out.
 */
export const personOnlyGuard = contributeEach({
  select: operation => operation.personOnly !== undefined,
  build: operation => ({
    phase: 'admit',
    name: 'person-only',
    guard: () =>
      Effect.map(Effect.service(CurrentInvocation), ({ participant }) =>
        participant.kind === 'human'
          ? Verdict.allow
          : Verdict.deny(`${participant.kind} "${participant.id}" cannot call ${operation.id}: only a person may. Ask the user to ${operation.personOnly}.`),
      ),
  }),
})

/** The guard alone, for a kernel built without the core plugin that carries it (a plugin's own tests). */
export const personOnlyPlugin = definePlugin({ id: 'person-only', version: '1.0.0', operations: [], setup: Effect.succeed([personOnlyGuard]) })
