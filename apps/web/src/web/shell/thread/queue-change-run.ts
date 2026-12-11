import { agentQueueMove, agentQueueRemove, agentQueueSend } from '@maocode/agent-loop/queue'
import type { DialogHost } from '@maocode/ui-control/dialog'
import { Effect } from 'effect'
import { describeError } from '../../errors.ts'
import type { KernelClient } from '../../kernel-client.ts'
import type { QueueChange } from '../../views/queue-change.ts'

/**
 * One queued message's change through `agent.queue.*`, loaded with the first change (the panel's `ChangeQueue` imports
 * it): Move, Remove, Send now (a steer of the running turn), Run next (first in line while a turn runs, sent at once
 * otherwise), Edit (taken out of the queue, its text answered for the composer), Retry (a failed one sent now) and Send
 * again (an uncertain one, sent only after the person confirms in the page dialog: it may already be in the thread). A
 * refusal is answered as words.
 */
export const runQueueChange = (
  client: KernelClient['Service'],
  dialogs: DialogHost,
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
      case 'Retry':
        return Effect.as(client.invoke(agentQueueSend, target), done)
      case 'SendAgain':
        return dialogs
          .confirm({
            plugin: 'agent-loop',
            title: 'Send this message again?',
            body: 'The server stopped after it was posted, so the agent may already have it. Check the thread first.',
            confirmLabel: 'Send again',
            tone: 'primary',
          })
          .pipe(
            Effect.flatMap(confirmed => (confirmed ? Effect.as(client.invoke(agentQueueSend, target), done) : Effect.succeed(done))),
            Effect.catch(busy => Effect.succeed({ error: `${busy.message}: ${busy.hint}.`, edited: null })),
          )
    }
  })()
  return run.pipe(Effect.catch(error => Effect.succeed({ error: describeError(error), edited: null })))
}
