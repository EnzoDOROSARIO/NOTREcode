import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { agentQueueList, agentQueueRemove, agentQueueSend, QueuedMessage } from '@maocode/agent-loop/queue'
import { Effect, Schema } from 'effect'
import { classes, inlineError, phoneTargets, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { iconMasks } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'

/**
 * The thread's queued messages, in the composer's dock (DSH's queue): what a person queued while a turn ran
 * (`agent.queue.list`), oldest first, each sent as its own turn once the running one completes. A row sends now (a steer
 * the running turn reads at its next step, `agent.queue.send`) or is removed (`agent.queue.remove`). An empty queue
 * draws nothing. The panel remounts it when it queued a message or the thread's turn started or ended.
 */

const QueueProps = Schema.Struct({ threadId: Schema.String, version: Schema.String })

const QueueMessage = UiSchema.TaggedEnum({
  Loaded: { messages: Schema.Array(QueuedMessage) },
  Failed: { message: Schema.String },
  PressedSend: { id: Schema.String },
  PressedRemove: { id: Schema.String },
})

const QueueEvents = UiSchema.TaggedEnum({})

const QueueModel = Schema.Struct({ messages: Schema.Array(QueuedMessage), error: Schema.String })

const listed = (client: KernelClient['Service'], threadId: string) =>
  client.invoke(agentQueueList, { threadId }).pipe(
    Effect.map(found => QueueMessage.Loaded({ messages: found.messages })),
    Effect.catch(error => Effect.succeed(QueueMessage.Failed({ message: `Could not read the queue: ${describeError(error)}` }))),
  )

class LoadQueue extends Command.Service<LoadQueue>()('queue/LoadQueue', { args: { threadId: Schema.String }, success: QueueMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId }) => listed(client, threadId)
    }),
  )
}

/** Send now or Remove, then the queue read again: another client may have changed it meanwhile. */
class ChangeQueue extends Command.Service<ChangeQueue>()('queue/ChangeQueue', {
  args: { threadId: Schema.String, id: Schema.String, send: Schema.Boolean },
  success: QueueMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId, id, send }) =>
        (send ? Effect.asVoid(client.invoke(agentQueueSend, { threadId, id })) : Effect.asVoid(client.invoke(agentQueueRemove, { threadId, id }))).pipe(
          Effect.andThen(listed(client, threadId)),
          Effect.catch(error => Effect.succeed(QueueMessage.Failed({ message: `Could not change the queue: ${describeError(error)}` }))),
        )
    }),
  )
}

const action = css.class({
  flex: 'none',
  minHeight: '28px',
  paddingInline: 1,
  border: 0,
  borderRadius: 'sm',
  backgroundColor: 'transparent',
  color: 'fg-subtle',
  font: 'inherit',
  fontSize: 'xs',
  cursor: 'pointer',
  _hover: { backgroundColor: 'bg-hover', color: 'fg' },
})

const styles = {
  part: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 1, minHeight: '32px', paddingInline: 1.5, color: 'fg-muted', fontSize: 'sm' }),
  text: css.class({ minWidth: 0, flex: 1 }),
}

const QueueDef = Html.component({ name: 'Queue', props: QueueProps, model: QueueModel, message: QueueMessage, events: QueueEvents })

const QueueNoDeps = QueueDef.make({
  init: $ => $.set({ messages: [], error: '' }).run(LoadQueue.make({ threadId: $.props.threadId })),
  update: {
    Loaded: ($, { messages }) => $.set({ messages, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    PressedSend: ($, { id }) => $.run(ChangeQueue.make({ threadId: $.props.threadId, id, send: true })),
    PressedRemove: ($, { id }) => $.run(ChangeQueue.make({ threadId: $.props.threadId, id, send: false })),
  },
  view: (h, model) =>
    model.messages.length === 0 && model.error === ''
      ? h.div.attr('data-part', 'queue')
      : h.div
          .class(styles.part)
          .attr('data-part', 'queue')
          .attr('aria-label', 'Queued messages')
          .children(
            ...model.messages.map(queued =>
              h.div
                .key(queued.id)
                .class(styles.row)
                .attr('data-queued', queued.id)
                .children(
                  h.span.class(iconMasks.clock).attr('aria-hidden', 'true'),
                  h.span.class(classes(styles.text, truncate)).attr('title', queued.text).children(`Queued · ${queued.text}`),
                  h.button
                    .attr('type', 'button')
                    .class(classes(action, phoneTargets))
                    .attr('data-queue-action', 'send')
                    .attr('aria-label', `Send now: ${queued.text}`)
                    .on('click', QueueMessage.PressedSend({ id: queued.id }))
                    .children('Send now'),
                  h.button
                    .attr('type', 'button')
                    .class(classes(action, phoneTargets))
                    .attr('data-queue-action', 'remove')
                    .attr('aria-label', `Remove: ${queued.text}`)
                    .on('click', QueueMessage.PressedRemove({ id: queued.id }))
                    .children('Remove'),
                ),
            ),
            ...(model.error === '' ? [] : [h.p.class(inlineError).attr('role', 'alert').children(model.error)]),
          ),
})

/** The queue part on Effect UI: its reads and writes go through the page's connection, provided by the panel at mount. */
export const Queue = QueueNoDeps.pipe(Component.provide([LoadQueue.layer, ChangeQueue.layer]))
