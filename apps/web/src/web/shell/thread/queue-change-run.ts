import { agentQueueMove, agentQueueRemove, agentQueueSend } from '@notrecode/agent-loop/queue'
import { artifactsGet } from '@notrecode/artifacts/contracts'
import type { MessagePart } from '@notrecode/threads/contracts'
import type { DialogHost } from '@notrecode/ui-control/dialog'
import { Effect } from 'effect'
import type { Pending } from '../../views/attachments.ts'
import { describeError } from '../../errors.ts'
import type { KernelClient } from '../../kernel-client.ts'
import type { QueueChange } from '../../views/queue-change.ts'

/** What an edit took out of the queue, for the composer: its words and its files. */
interface Edited {
  readonly text: string
  readonly files: ReadonlyArray<Pending>
}

/** A change's answer: why it was refused (`''` when it was not), and what an edit took out. */
interface Changed {
  readonly error: string
  readonly edited: Edited | null
}

/**
 * A queued message's stored files, read back as the composer holds a pasted one (owner 2026-12-12: an edit lost its
 * picture). Its annotations come back on their own: the annotations plugin restores the drafts a removed message held.
 * A file that can no longer be read is left out rather than failing the edit.
 */
const filesOf = (client: KernelClient['Service'], parts: ReadonlyArray<MessagePart>) =>
  Effect.forEach(
    parts.flatMap(part => (part._tag === 'AttachmentRef' && part.uri.startsWith('artifact:') ? [part] : [])),
    part =>
      client.invoke(artifactsGet, { id: part.uri.slice('artifact:'.length), include: 'base64' }).pipe(
        Effect.map((found): ReadonlyArray<Pending> => {
          if (found.base64 === null) return []
          const file = {
            name: part.name ?? found.artifact.name ?? 'attachment',
            mediaType: part.mediaType,
            size: part.size ?? found.artifact.size,
            dataUrl: `data:${part.mediaType};base64,${found.base64}`,
          }
          return [part.imageRef === undefined ? file : { ...file, imageRef: part.imageRef }]
        }),
        Effect.orElseSucceed((): ReadonlyArray<Pending> => []),
      ),
    { concurrency: 4 },
  ).pipe(Effect.map(found => found.flat()))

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
): Effect.Effect<Changed> => {
  const target = { threadId: input.threadId, id: input.id }
  const done: Changed = { error: '', edited: null }
  const change = input.change
  const run = ((): Effect.Effect<Changed, unknown> => {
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
        return Effect.flatMap(client.invoke(agentQueueRemove, target), found =>
          found.removed === null
            ? Effect.succeed(done)
            : Effect.map(filesOf(client, found.removed.attachments), (files): Changed => ({ error: '', edited: { text: found.removed?.text ?? '', files } })),
        )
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
