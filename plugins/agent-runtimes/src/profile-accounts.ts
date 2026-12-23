import type { ExternalTurnInput } from '@notrecode/agent-runtime-contracts/turn'
import { Option } from 'effect'

/** The profile a turn carried, for the turn that follows it: the same agent, so the same brief and the same accounts. */
export const profileOf = (turn: Option.Option<Pick<ExternalTurnInput, 'profile'>>): Pick<ExternalTurnInput, 'profile'> =>
  Option.match(turn, { onNone: () => ({}), onSome: ({ profile }) => (profile === undefined ? {} : { profile }) })
