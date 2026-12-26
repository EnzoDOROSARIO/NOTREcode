import { Verdict } from '@notrecode/kernel/contribution'
import { callerIsPerson, callerRootedAtOwner } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'

/** The switches that let an account cost more than its plan, as a call that adds or updates an account names them. */
interface SpendingSwitches {
  readonly allowExtraUsage?: boolean | undefined
  readonly spendCredit?: boolean | undefined
}

/** The refusal is a command the owner copies, so only a plain account name is ever put in it. */
const named = (account: string | undefined) => (account !== undefined && /^[\w.:@-]+$/u.test(account) ? account : '<account>')

/**
 * Switching on spending beyond a plan is the owner's own decision: a person at their own credential, acting for nobody.
 * An agent, its shell, a trigger or a plan is refused even when the owner started it, and so is a granted token, whatever
 * its grant names: an agent could mint one. Switching off, and every other field, stays open to whoever may make the call.
 */
export const spendingIsForAPerson = (account: string | undefined, switches: SpendingSwitches): Effect.Effect<Verdict> => {
  const flags = [...(switches.allowExtraUsage === true ? ['--allow-extra-usage'] : []), ...(switches.spendCredit === true ? ['--spend-credit'] : [])]
  if (flags.length === 0) return Effect.succeed(Verdict.allow)

  return Effect.map(Effect.all([callerIsPerson, callerRootedAtOwner]), ([person, owner]) =>
    person && owner
      ? Verdict.allow
      : Verdict.deny(
          `only the owner may switch on spending beyond a plan, in person: ask them to run \`notre accounts update ${named(account)} ${flags.join(' ')}\`. Anything else in this call works without that switch`,
        ),
  )
}
