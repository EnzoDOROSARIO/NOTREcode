import type { AccountChoice } from '@notrecode/runtime-contracts/account-choice'
import type { ExternalTurnInput } from './turn.ts'

/** What an agent says about who pays: its accounts, and the CLI it runs on. */
interface PayingAgent {
  readonly account?: AccountChoice | null
  readonly harness?: string | null
  readonly model: string | null
}

/**
 * Who pays for a turn that carries an agent profile and names no account: the profile's own `account`, when `runtime` is
 * the CLI that agent runs on. An account of one provider says nothing about a turn moved to another CLI, so there it is
 * left out. One id is that account only; several are the turn's `accounts`, leased in their order.
 */
export const accountsOfProfile = (profile: PayingAgent | undefined, runtime: string): Pick<ExternalTurnInput, 'account' | 'accounts'> => {
  const account = profile?.account ?? null
  if (profile === undefined || account === null) return {}
  if (profile.harness !== runtime && profile.model?.startsWith(`${runtime}/`) !== true) return {}
  if (typeof account === 'string') return { account }
  return account.ids.length === 1 && account.rest !== 'any' ? { account: account.ids[0] } : { accounts: account }
}
