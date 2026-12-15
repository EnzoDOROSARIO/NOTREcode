import { Schema } from 'effect'

/**
 * The message extension a native turn posts on its first answer when it runs on an agent the caller explicitly named
 * instead of the one the thread had: the "agent changed" line every timeline reads, as `agent.model` is for a model.
 */
export const agentChangePartKind = 'agent.profile'

export const AgentChange = Schema.Struct({
  /** The thread's agent before the switch; null when it had none of its own. */
  from: Schema.NullOr(Schema.String),
  to: Schema.String,
  /** The participant whose choice it was. */
  by: Schema.String,
})
export type AgentChange = typeof AgentChange.Type
