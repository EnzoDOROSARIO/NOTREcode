import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { askPerson } from '@notrecode/web-plugin/ask-person'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { changeEvents } from '@notrecode/web-plugin/change-signals'
import { KernelClient } from '@notrecode/web-plugin/client'
import { PageDialog } from '@notrecode/web-plugin/dialog'
import { describeError } from '@notrecode/web-plugin/errors'
import { LiveRead } from '@notrecode/web-plugin/live-read'
import { Effect, Layer, Schema } from 'effect'
import { PresetLeaveResult, RevertedItem, presetsActive, presetsLeave } from '../contracts.ts'

/**
 * The Leave zen mode control (`threads.list-toolbar`): drawn only while `presets.active` names `zen`, so today's toolbar
 * is unchanged without it. A press previews what leaving puts back (`presets.leave` without `confirm`, writing nothing),
 * asks in the page dialog with what goes back and what stays, and only the dialog's confirm calls `presets.leave` with
 * `confirm: true`. When the person changed values since, a second question offers to put them back too; its cancel keeps
 * them and still leaves. A failure says why and the next step in the dialog.
 */

const zen = 'zen'

export const LeaveZenMessage = UiSchema.TaggedEnum({
  /** `presets.active` answered; `false` hides the control completely. */
  Loaded: { active: Schema.Boolean },
  Clicked: {},
  Previewed: { result: PresetLeaveResult },
  /** The person said yes in the page dialog, keeping any changes made since. */
  LeaveConfirmed: {},
  /** The person said yes to putting their changes back too. */
  LeaveRestored: {},
  /** The person said no: nothing runs. */
  Declined: {},
  Left: { result: PresetLeaveResult },
  Failed: { message: Schema.String },
  Acknowledged: {},
})

/** `presets.active`: whether `zen` is on. A refused read hides the control rather than offering an action that fails. */
export const readActive = KernelClient.use(client => client.invoke(presetsActive, { name: zen })).pipe(
  Effect.match({
    onSuccess: active => LeaveZenMessage.Loaded({ active: active.includes(zen) }),
    onFailure: () => LeaveZenMessage.Loaded({ active: false }),
  }),
)

/** Applying or leaving a preset reloads the plugins, wherever it was done: the control reads again on each reload. */
export const liveActive = LiveRead.follow({
  changes: changeEvents({ reloads: true }),
  read: readActive,
  failed: () => LeaveZenMessage.Loaded({ active: false }),
})

/** `presets.leave` without `confirm`: what going back would do, and writes nothing. */
export class PreviewLeave extends Command.Service<PreviewLeave>()('leave-zen/PreviewLeave', { args: {}, success: LeaveZenMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(presetsLeave, { name: zen }).pipe(
          Effect.match({
            onSuccess: result => LeaveZenMessage.Previewed({ result }),
            onFailure: error => LeaveZenMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** One item by its name: a plugin's id alone, anything else with its kind. */
const itemName = (item: RevertedItem): string => (item.kind === 'plugin' ? item.id : `${item.kind} ${item.id}`)

/** One item under its heading. */
const itemLine = (item: RevertedItem): string => `• ${itemName(item)}${item.reason === null ? '' : ` — ${item.reason}`}`

/** One line per item with a key changed since the preset: its name and the changed keys, never values. */
const editedLines = (items: ReadonlyArray<RevertedItem>): ReadonlyArray<string> =>
  items.flatMap(item => (item.edited === undefined || item.edited.length === 0 ? [] : [`• ${itemName(item)} — ${item.edited.join(', ')}`]))

/** What leaving does, grouped by what happens to each item; an empty group is not drawn. */
export const leaveWords = (items: ReadonlyArray<RevertedItem>): string => {
  const group = (heading: string, outcomes: ReadonlyArray<RevertedItem['outcome']>) => {
    const listed = items.filter(item => outcomes.includes(item.outcome))
    return listed.length === 0 ? [] : [[heading, ...listed.map(itemLine)].join('\n')]
  }
  const changed = editedLines(items)
  const groups = [
    ...group('Back to how it was before zen mode:', ['restored', 'patched']),
    ...group('Removed:', ['removed']),
    ...group('Stays as it is now:', ['kept']),
    ...(changed.length === 0 ? [] : [['You changed these since, they stay:', ...changed].join('\n')]),
  ]
  return groups.length === 0 ? 'Nothing else changes.' : groups.join('\n\n')
}

/** The page-dialog question a person answers before leaving: its yes is the only path to `presets.leave { confirm: true }`. */
export class AskLeave extends Command.Service<AskLeave>()('leave-zen/AskLeave', {
  args: { items: Schema.Array(RevertedItem) },
  success: LeaveZenMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog

      return ({ items }: { readonly items: ReadonlyArray<RevertedItem> }) =>
        askPerson<typeof LeaveZenMessage.Type>(dialogs, {
          plugin: 'plugin-manager',
          title: 'Leave zen mode?',
          body: `This changes every device that uses this server. To turn zen mode back on, open Search and type “zen”.\n\n${leaveWords(items)}`,
          confirmLabel: 'Leave',
          tone: 'primary',
          yes: LeaveZenMessage.LeaveConfirmed(),
          no: LeaveZenMessage.Declined(),
          busy: message => LeaveZenMessage.Failed({ message }),
        }).pipe(
          Effect.flatMap(message => {
            const changed = editedLines(items)
            if (message._tag !== 'LeaveConfirmed' || changed.length === 0) return Effect.succeed(message)

            return askPerson<typeof LeaveZenMessage.Type>(dialogs, {
              plugin: 'plugin-manager',
              title: 'Put your changes back too?',
              body: `${changed.join('\n')}\n\nCancel keeps them. Closing this still leaves zen mode.`,
              confirmLabel: 'Put them back',
              tone: 'primary',
              yes: LeaveZenMessage.LeaveRestored(),
              no: LeaveZenMessage.LeaveConfirmed(),
              busy: message => LeaveZenMessage.Failed({ message }),
            })
          }),
        )
    }),
  )
}

/** `presets.leave` with `confirm: true`: puts back what zen set and switches off what it turned on from off. */
export class LeaveZen extends Command.Service<LeaveZen>()('leave-zen/LeaveZen', {
  args: { restore: Schema.optionalKey(Schema.Literals(['restored'])) },
  success: LeaveZenMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ restore }: { readonly restore?: 'restored' | undefined }) =>
        client.invoke(presetsLeave, restore === undefined ? { name: zen, confirm: true } : { name: zen, confirm: true, restore }).pipe(
          Effect.match({
            onSuccess: result => LeaveZenMessage.Left({ result }),
            onFailure: error => LeaveZenMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** A failed leave's own dialog: what went wrong and the one next step, in the page's words. */
export class ExplainFailure extends Command.Service<ExplainFailure>()('leave-zen/ExplainFailure', {
  args: { message: Schema.String },
  success: LeaveZenMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog

      return ({ message }: { readonly message: string }) =>
        dialogs.confirm({ plugin: 'plugin-manager', title: 'Leave zen mode failed', body: message, confirmLabel: 'Close', tone: 'primary' }).pipe(
          Effect.as(LeaveZenMessage.Acknowledged()),
          Effect.catchTag('DialogBusy', () => Effect.succeed(LeaveZenMessage.Acknowledged())),
        )
    }),
  )
}

const styles = {
  root: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5, minWidth: 0 }),
  leave: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxSizing: 'border-box',
    flex: 'none',
    width: '28px',
    minHeight: '28px',
    padding: 0,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '-2px' },
    _disabled: { opacity: 0.5, cursor: 'not-allowed' },
    phone: { minHeight: '44px', width: '44px' },
    touch: { minHeight: '44px' },
  }),
  error: css.class({ fontSize: 'xs', color: 'danger-ink', overflowWrap: 'anywhere' }),
}

const Model = Schema.Struct({
  active: Schema.Boolean,
  busy: Schema.Boolean,
  /** The last failure's words, kept beside the button too when the failure dialog cannot show. */
  error: Schema.String,
})
type Model = typeof Model.Type

export const leaveZenComponent = Html.component({ name: 'LeaveZen', model: Model, message: LeaveZenMessage, events: IslandEvents }).make({
  init: $ => $.set({ active: false, busy: false, error: '' }),
  subscriptions: () => [Subscription.make('active', liveActive)],
  update: {
    Loaded: ($, { active }) => $.evolve({ active, busy: false, error: active ? $.model.error : '' }),
    Clicked: $ => ($.model.busy ? $ : $.evolve({ busy: true, error: '' }).run(PreviewLeave.make())),
    Previewed: ($, { result }) => $.evolve({ busy: false }).run(AskLeave.make({ items: result.items })),
    Declined: $ => $.evolve({ busy: false }),
    LeaveConfirmed: $ => ($.model.busy ? $ : $.evolve({ busy: true, error: '' }).run(LeaveZen.make())),
    LeaveRestored: $ => ($.model.busy ? $ : $.evolve({ busy: true, error: '' }).run(LeaveZen.make({ restore: 'restored' }))),
    Left: $ => $.evolve({ active: false, busy: false, error: '' }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }).run(ExplainFailure.make({ message })),
    Acknowledged: $ => $,
  },
  view: (h, model) =>
    !model.active
      ? h.span.attr('data-leave-zen', 'none').attr('hidden', '')
      : h.span
          .class(styles.root)
          .attr('data-leave-zen', '')
          .children(
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: LeaveZenMessage.Clicked() })
              .attr('id', 'leave-zen')
              .attr('data-action', 'leave-zen')
              .attr('aria-label', 'Leave zen mode')
              .attr('data-tip', 'Leave zen mode')
              .class(styles.leave)
              .children(h.span.class(iconMasks.collapse).attr('data-part', 'leave-zen-icon').attr('aria-hidden', 'true')),
            model.error === '' ? [] : h.span.attr('role', 'alert').class(styles.error).children(model.error),
          ),
})

export default {
  component: leaveZenComponent.pipe(
    Component.provide([
      PreviewLeave.layer,
      LeaveZen.layer,
      AskLeave.layer.pipe(Layer.provide(PageDialog.layer)),
      ExplainFailure.layer.pipe(Layer.provide(PageDialog.layer)),
    ]),
  ),
  events: IslandEvents,
} satisfies IslandModule
