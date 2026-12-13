import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Schema } from 'effect'
import { classes, inlineError, phoneTargets } from '@notrecode/web-plugin/design'
import { stackReadable, stackText } from '@notrecode/web-plugin/stack-card'
import { css } from '@notrecode/design/css'
import { describeError, unlessNotExposed } from '../errors.ts'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { KernelClient } from '../kernel-client.ts'

/**
 * The thread's automations, one part in the composer's dock (DSH's thread automations): every trigger armed for this
 * thread (`triggers.list`, enabled only), reminders and recurring prompts alike, with what it does, how often it fired,
 * Run now (`triggers.fire`) and Cancel (`triggers.disable`). Its Remind control arms another wake-up (30 minutes, 2
 * hours, tomorrow) through the panel; a thread with none sets its first from the palette ("Remind me in 30 minutes",
 * `page.thread.remind`) or `notre wake`, and nothing armed draws nothing. The triggers contract loads with the first read.
 */

const Reminder = Schema.Struct({ id: Schema.String, summary: Schema.String, fires: Schema.Number })

const RemindersProps = Schema.Struct({
  threadId: Schema.String,
  /** Bumped by the panel after it set a reminder: a new value reads the list again. */
  version: Schema.Number,
})

const After = Schema.Literals(['30m', '2h', '1d'])

export const RemindersMessage = UiSchema.TaggedEnum({
  Loaded: { reminders: Schema.Array(Reminder) },
  Failed: { message: Schema.String },
  Cancelled: { id: Schema.String },
  RanNow: { id: Schema.String },
  ToggledRemind: {},
  PickedRemind: { after: After },
})

/** A wake-up asked for from the part: the panel arms it (`page.thread.remind`'s own message) and remounts the part. */
export const RemindersEvents = UiSchema.TaggedEnum({ Remind: { after: After } })

const RemindersModel = Schema.Struct({ reminders: Schema.Array(Reminder), error: Schema.String, picking: Schema.Boolean })

const triggers = Effect.promise(() => import('@notrecode/triggers/contracts'))

const list = (client: KernelClient['Service'], threadId: string) =>
  triggers.pipe(
    Effect.flatMap(({ triggersList }) => client.invoke(triggersList, { threadId, enabled: true })),
    Effect.map(found => RemindersMessage.Loaded({ reminders: found.map(trigger => ({ id: trigger.id, summary: trigger.summary, fires: trigger.fires })) })),
    Effect.catch(error =>
      Effect.succeed(
        unlessNotExposed<typeof RemindersMessage.Type>(error, {
          quiet: RemindersMessage.Loaded({ reminders: [] }),
          failed: said => RemindersMessage.Failed({ message: `Could not read the reminders: ${said}` }),
        }),
      ),
    ),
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
  args: { threadId: Schema.String, id: Schema.String, now: Schema.optionalKey(Schema.Boolean) },
  success: RemindersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      // `now`: Run now fires it once (its own checks apply) and keeps it armed; otherwise Cancel disarms it.
      return ({ threadId, id, now }) =>
        triggers.pipe(
          Effect.flatMap(({ triggersDisable, triggersFire }) =>
            now === true
              ? Effect.asVoid(client.invoke(triggersFire, { id, summary: 'run now from the thread' }))
              : Effect.asVoid(client.invoke(triggersDisable, { id })),
          ),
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
  fires: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs' }),
  head: css.class({ display: 'flex', alignItems: 'center', gap: 1, minHeight: '28px', paddingInline: 1.5, color: 'fg-subtle', fontSize: 'xs' }),
  picks: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5, paddingInline: 1.5 }),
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
  init: $ => $.set({ reminders: [], error: '', picking: false }).run(LoadReminders.make({ threadId: $.props.threadId })),
  update: {
    Loaded: ($, { reminders }) => $.evolve({ reminders, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Cancelled: ($, { id }) => $.run(CancelReminder.make({ threadId: $.props.threadId, id })),
    RanNow: ($, { id }) => $.run(CancelReminder.make({ threadId: $.props.threadId, id, now: true })),
    ToggledRemind: $ => $.evolve({ picking: !$.model.picking }),
    PickedRemind: ($, { after }) => $.evolve({ picking: false }).emit(RemindersEvents.Remind({ after })),
  },
  view: (h, model) =>
    model.reminders.length === 0 && model.error === ''
      ? h.div.attr('data-part', 'reminders')
      : h.div
          .class(styles.part)
          .attr('data-part', 'reminders')
          .attr('aria-label', 'Automations')
          .children(
            h.div.class(styles.head).children(
              h.span.children(`Automations · ${model.reminders.length}`),
              h.button
                .attr('type', 'button')
                .class(classes(styles.cancel, phoneTargets))
                .attr('data-reminders-action', 'remind')
                .attr('aria-expanded', model.picking ? 'true' : 'false')
                .on('click', RemindersMessage.ToggledRemind())
                .children('+ Remind'),
            ),
            ...(model.picking
              ? [
                  h.div.class(styles.picks).children(
                    ...(
                      [
                        ['30m', 'In 30 minutes'],
                        ['2h', 'In 2 hours'],
                        ['1d', 'Tomorrow'],
                      ] as const
                    ).map(([after, label]) =>
                      h.button
                        .key(after)
                        .attr('type', 'button')
                        .class(classes(styles.cancel, phoneTargets))
                        .attr('data-remind-after', after)
                        .on('click', RemindersMessage.PickedRemind({ after }))
                        .children(label),
                    ),
                  ),
                ]
              : []),
            ...model.reminders.map(reminder =>
              h.div
                .key(reminder.id)
                .class(styles.row)
                .attr('data-reminder', reminder.id)
                .children(
                  h.span.class(iconMasks.clock).attr('aria-hidden', 'true'),
                  h.span.class(classes(styles.summary, stackText)).attrs(stackReadable(reminder.summary)).children(reminder.summary),
                  ...(reminder.fires === 0 ? [] : [h.span.class(styles.fires).children(`fired ${reminder.fires}×`)]),
                  h.button
                    .attr('type', 'button')
                    .class(classes(styles.cancel, phoneTargets))
                    .attr('data-reminder-action', 'run')
                    .attr('aria-label', `Run now: ${reminder.summary}`)
                    .on('click', RemindersMessage.RanNow({ id: reminder.id }))
                    .children('Run now'),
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
