import { Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'

/** Participant kinds that may never decide a review or approve an envelope; MCP callers go through the MCP server's own approval. */
const nonHumanKinds: ReadonlySet<string> = new Set(['agent', 'automation', 'bot', 'webhook', 'worker'])

const only = (what: string) =>
  Effect.map(Effect.service(CurrentInvocation), invocation =>
    nonHumanKinds.has(invocation.participant.kind)
      ? Verdict.deny(
          `${invocation.participant.kind} ${invocation.participant.id} cannot ${what}; ask the user to do it (notre review, or the review card in the thread)`,
        )
      : Verdict.allow,
  )

/** The admit guard of decisions only a person makes: review decisions and approval envelopes. */
export class Humans {
  static readonly only = only
}
