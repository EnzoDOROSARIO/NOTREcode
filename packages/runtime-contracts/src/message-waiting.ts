import { Context, Effect } from 'effect'

/**
 * Completes when a person's message waits for the turn a call runs in. A command that takes long hands itself over as a
 * background job then, so the agent reads the message and the command goes on. Never completes outside an agent's turn.
 */
export const MessageWaiting = Context.Reference<Effect.Effect<void>>('notrecode/MessageWaiting', { defaultValue: () => Effect.never })
