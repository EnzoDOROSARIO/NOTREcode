import type { AgentInfo } from '@notrecode/agent-loop/contracts'
import type { ExternalTurnInput } from '@notrecode/agent-runtime-contracts/turn'
import { Option } from 'effect'

/**
 * Who pays for a turn that carries an agent profile and names no account: the profile's own `account`, when `runtime` is
 * the CLI that agent runs on. An account of one provider says nothing about a turn moved to another CLI, so there it is
 * left out. One id is that account only; several are the turn's `accounts`, leased in their order.
 */
export const accountsOfProfile = (
  profile: Pick<AgentInfo, 'account' | 'harness' | 'model'> | undefined,
  runtime: string,
): Pick<ExternalTurnInput, 'account' | 'accounts'> => {
  const account = profile?.account ?? null
  if (profile === undefined || account === null) return {}
  if (profile.harness !== runtime && profile.model?.startsWith(`${runtime}/`) !== true) return {}
  if (typeof account === 'string') return { account }
  return account.ids.length === 1 && account.rest !== 'any' ? { account: account.ids[0] } : { accounts: account }
}

/** The profile a turn carried, for the turn that follows it: the same agent, so the same brief and the same accounts. */
export const profileOf = (turn: Option.Option<Pick<ExternalTurnInput, 'profile'>>): Pick<ExternalTurnInput, 'profile'> =>
  Option.match(turn, { onNone: () => ({}), onSome: ({ profile }) => (profile === undefined ? {} : { profile }) })
