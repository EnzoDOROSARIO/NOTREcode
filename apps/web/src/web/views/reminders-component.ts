import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Schema } from 'effect'
import { classes, inlineError, phoneTargets, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { iconMasks } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'

/**
 * The thread's reminders, one part in the composer's dock instead of a header popover: each wake-up still armed for
 * this thread (`triggers.list`, enabled only) with its summary and a Cancel (`triggers.disable`). A reminder is set from
 * the palette ("Remind me in 30 minutes", `page.thread.remind`) or by `mao wake`; nothing armed draws nothing. The
 * triggers contract loads with the first read, not with the page.
 */

const Reminder = Schema.Struct({ id: Schema.String, summary: Schema.String })

const RemindersProps = Schema.Struct({
  threadId: Schema.String,
  /** Bumped by the panel after it set a reminder: a new value reads the list again. */
  version: Schema.Number,
})

export const RemindersMessage = UiSchema.TaggedEnum({
  Loaded: { reminders: Schema.Array(Reminder) },
  Failed: { message: Schema.String },
  Cancelled: { id: Schema.String },
})

const RemindersEvents = UiSchema.TaggedEnum({})

const RemindersModel = Schema.Struct({ reminders: Schema.Array(Reminder), error: Schema.String })

const triggers = Effect.promise(() => import('@maocode/triggers/contracts'))

const list = (client: KernelClient['Service'], threadId: string) =>
  triggers.pipe(
    Effect.flatMap(({ triggersList }) => client.invoke(triggersList, { threadId, enabled: true })),
    Effect.map(found => RemindersMessage.Loaded({ reminders: found.map(trigger => ({ id: trigger.id, summary: trigger.summary })) })),
    Effect.catch(error => Effect.succeed(RemindersMessage.Failed({ message: `Could not read the reminders: ${describeError(error)}` }))),
  )

export class LoadReminders extends Command.Service<LoadReminders>()('reminders/LoadReminders', {
  args: { threadId: Schema.String },
  success: RemindersMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId }) => list(client, threadId)
    }),
  )
}

export class CancelReminder extends Command.Service<CancelReminder>()('reminders/CancelReminder', {
  args: { threadId: Schema.String, id: Schema.String },
  success: RemindersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId, id }) =>
        triggers.pipe(
          Effect.flatMap(({ triggersDisable }) => client.invoke(triggersDisable, { id })),
          Effect.andThen(list(client, threadId)),
          Effect.catch(error => Effect.succeed(RemindersMessage.Failed({ message: `Could not cancel it: ${describeError(error)}` }))),
        )
    }),
  )
}

const styles = {
  part: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 1, minHeight: '32px', paddingInline: 1.5, color: 'fg-muted', fontSize: 'sm' }),
  summary: css.class({ minWidth: 0, flex: 1 }),
  cancel: css.class({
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
  }),
}

const RemindersDef = Html.component({
  name: 'Reminders',
  props: RemindersProps,
  model: RemindersModel,
  message: RemindersMessage,
  events: RemindersEvents,
})

export const RemindersNoDeps = RemindersDef.make({
  init: $ => $.set({ reminders: [], error: '' }).run(LoadReminders.make({ threadId: $.props.threadId })),
  update: {
    Loaded: ($, { reminders }) => $.set({ reminders, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Cancelled: ($, { id }) => $.run(CancelReminder.make({ threadId: $.props.threadId, id })),
  },
  view: (h, model) =>
    model.reminders.length === 0 && model.error === ''
      ? h.div.attr('data-part', 'reminders')
      : h.div
          .class(styles.part)
          .attr('data-part', 'reminders')
          .attr('aria-label', 'Reminders')
          .children(
            ...model.reminders.map(reminder =>
              h.div
                .key(reminder.id)
                .class(styles.row)
                .attr('data-reminder', reminder.id)
                .children(
                  h.span.class(iconMasks.clock).attr('aria-hidden', 'true'),
                  h.span.class(classes(styles.summary, truncate)).attr('title', reminder.summary).children(`Reminder · ${reminder.summary}`),
                  h.button
                    .attr('type', 'button')
                    .class(classes(styles.cancel, phoneTargets))
                    .attr('aria-label', `Cancel: ${reminder.summary}`)
                    .on('click', RemindersMessage.Cancelled({ id: reminder.id }))
                    .children('Cancel'),
                ),
            ),
            ...(model.error === '' ? [] : [h.p.class(inlineError).attr('role', 'alert').children(model.error)]),
          ),
})

/** The reminders part on Effect UI: its reads go through the page's connection, provided by the panel at mount. */
export const Reminders = RemindersNoDeps.pipe(Component.provide(LoadReminders.layer), Component.provide(CancelReminder.layer))
