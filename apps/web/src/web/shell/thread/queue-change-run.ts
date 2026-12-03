import { agentQueueMove, agentQueueRemove, agentQueueSend } from '@maocode/agent-loop/queue'
import { Effect } from 'effect'
import { describeError } from '../../errors.ts'
import type { KernelClient } from '../../kernel-client.ts'
import type { QueueChange } from '../../views/queue-change.ts'

/**
 * One queued message's change through `agent.queue.*`, loaded with the first change (the panel's `ChangeQueue` imports
 * it): Move, Remove, Send now (a steer of the running turn), Run next (first in line while a turn runs, sent at once
 * otherwise) and Edit (taken out of the queue, its text answered for the composer). A refusal is answered as words.
 */
export const runQueueChange = (
  client: KernelClient['Service'],
  input: { readonly threadId: string; readonly id: string; readonly change: QueueChange; readonly busy: boolean },
): Effect.Effect<{ readonly error: string; readonly edited: string | null }> => {
  const target = { threadId: input.threadId, id: input.id }
  const done = { error: '', edited: null }
  const change = input.change
  const run = (() => {
    switch (change._tag) {
      case 'Move':
        return Effect.as(client.invoke(agentQueueMove, { ...target, index: change.index }), done)
      case 'Remove':
        return Effect.as(client.invoke(agentQueueRemove, target), done)
      case 'SendNow':
        return Effect.as(client.invoke(agentQueueSend, target), done)
      case 'RunNext':
        return input.busy ? Effect.as(client.invoke(agentQueueMove, { ...target, index: 0 }), done) : Effect.as(client.invoke(agentQueueSend, target), done)
      case 'Edit':
        return Effect.map(client.invoke(agentQueueRemove, target), found => ({ error: '', edited: found.removed?.text ?? null }))
    }
  })()
  return run.pipe(Effect.catch(error => Effect.succeed({ error: describeError(error), edited: null })))
}
