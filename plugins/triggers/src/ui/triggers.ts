import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Fire, Trigger, triggersDisable, triggersEnable, triggersHistory, triggersList } from '../contracts.ts'
import { Effect, Layer, Schema, Stream } from 'effect'
import { askPerson } from '@notrecode/web-plugin/ask-person'
import { PageDialog } from '@notrecode/web-plugin/dialog'
import { classes, inlineError, phoneTargets, settingsNote } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { describeError } from '@notrecode/web-plugin/errors'
import { KernelClient } from '@notrecode/web-plugin/client'
import { PanelParts, panelClasses } from '@notrecode/web-plugin/panel'
import { PanelUrl } from '@notrecode/web-plugin/url-state'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { TextKit } from '@notrecode/runtime-contracts/text'

/**
 * The Triggers panel: every trigger this installation has, its history, and a confirmed switch, whether `notre wake`, a
 * project trigger file or another thread created it. It lists (`triggers.list`), reads one
 * trigger's fires (`triggers.history`) and switches one (`triggers.enable` / `triggers.disable`); firing, creating and
 * removing stay on the CLI and the agent until they have a surface of their own. An Effect UI island
 * (`effect-ui/island.ts`) opened as the Triggers panel; the trigger whose history is open is the URL's `trigger`
 * (`url-state.ts`), so a reload or a link opens the same one.
 */

/** The fires one trigger's history shows: enough to see a nightly run's week, short enough for a phone. */
const historySize = 20

/** The Triggers panel's own URL state (`p.triggers.trigger`): the trigger whose history a link opens. */
export const triggersUrl = PanelUrl.make({ plugin: 'triggers', fields: { trigger: Schema.String }, defaults: { trigger: '' } })

export const TriggersMessage = UiSchema.TaggedEnum({
  Loaded: { triggers: Schema.Array(Trigger) },
  LoadedHistory: { id: Schema.String, fires: Schema.Array(Fire) },
  /** A row's switch: the confirmation is asked first, `Confirmed` runs it. */
  ClickedSwitch: { id: Schema.String },
  ClickedHistory: { id: Schema.String },
  Cancelled: {},
  Confirmed: {},
  /** The trigger `triggers.enable` or `triggers.disable` returned, with the new state: one row changes, not the list. */
  Switched: { trigger: Trigger },
  /** The address bar moved (Back or Forward): this is the trigger whose history it names. */
  OpenedByUrl: { id: Schema.String },
  Failed: { message: Schema.String },
})

/** `triggers.list`: every trigger, newest first, with no thread filter: this section is the installation's. */
export class LoadTriggers extends Command.Service<LoadTriggers>()('triggers-island/LoadTriggers', {
  args: {},
  success: TriggersMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(triggersList, {}).pipe(
          Effect.match({
            onSuccess: triggers => TriggersMessage.Loaded({ triggers }),
            onFailure: error => TriggersMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `triggers.history`: why the open trigger fired, or did not, newest first. */
export class LoadHistory extends Command.Service<LoadHistory>()('triggers-island/LoadHistory', {
  args: { id: Schema.String },
  success: TriggersMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id }: { readonly id: string }) =>
        client.invoke(triggersHistory, { id, limit: historySize }).pipe(
          Effect.match({
            onSuccess: fires => TriggersMessage.LoadedHistory({ id, fires }),
            onFailure: error => TriggersMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/**
 * `triggers.enable` or `triggers.disable`, whichever the row asked for: turning a trigger off leaves it and its history
 * in place, so the same switch turns it back on.
 */
/** Switching a trigger asks first: a person answers it in the page dialog, and their answer is `Confirmed` or `Cancelled`. */
export class AskConfirm extends Command.Service<AskConfirm>()('triggers-island/AskConfirm', {
  args: { title: Schema.String, body: Schema.String, confirmLabel: Schema.String, danger: Schema.Boolean },
  success: TriggersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog

      return ({
        title,
        body,
        confirmLabel,
        danger,
      }: {
        readonly title: string
        readonly body: string
        readonly confirmLabel: string
        readonly danger: boolean
      }) =>
        askPerson<typeof TriggersMessage.Type>(dialogs, {
          plugin: 'triggers',
          title,
          body,
          confirmLabel,
          tone: danger ? 'danger' : 'primary',
          yes: TriggersMessage.Confirmed(),
          no: TriggersMessage.Cancelled(),
          busy: message => TriggersMessage.Failed({ message }),
        })
    }),
  )
}

export class SetEnabled extends Command.Service<SetEnabled>()('triggers-island/SetEnabled', {
  args: { id: Schema.String, enabled: Schema.Boolean },
  success: TriggersMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id, enabled }: { readonly id: string; readonly enabled: boolean }) =>
        client.invoke(enabled ? triggersEnable : triggersDisable, { id }).pipe(
          Effect.match({
            onSuccess: trigger => TriggersMessage.Switched({ trigger }),
            onFailure: error => TriggersMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({ '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  head: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, paddingBlock: 1.25, paddingInline: 1.75, phone: { flexWrap: 'wrap' } }),
  /** The whole row of facts is the tap target: 44 px on a phone, and the keyboard reaches it as one button. */
  facts: css.class({
    display: 'flex',
    alignItems: 'baseline',
    gap: 1,
    flex: '1 1 auto',
    minWidth: '0px',
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'md',
    textAlign: 'left',
    cursor: 'pointer',
    overflowWrap: 'anywhere',
    _hover: { backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px', flexBasis: '100%' },
  }),
  state: css.class({ color: 'fg-muted', fontSize: 'xs', whiteSpace: 'nowrap', flexShrink: 0 }),
  summary: css.class({ flex: '1 1 auto', minWidth: '0px' }),
  factsLine: css.class({ color: 'fg-muted', fontSize: 'xs', whiteSpace: 'nowrap', flexShrink: 0 }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  history: css.class({
    margin: 0,
    padding: 0,
    paddingBottom: 1.25,
    paddingInline: 1.75,
    listStyle: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
  }),
  fire: css.class({ display: 'flex', gap: 1, flexWrap: 'wrap', fontSize: 'sm', overflowWrap: 'anywhere' }),
  at: css.class({ color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }),
  outcome: css.class({ color: 'fg-muted', fontSize: 'xs', whiteSpace: 'nowrap' }),
  reason: css.class({ flex: '1 1 200px', minWidth: '0px' }),
}

const TriggersModel = Schema.Struct({
  triggers: Schema.Array(Trigger),
  /** The trigger whose history is open; `''` when every row is collapsed. */
  open: Schema.String,
  fires: Schema.Array(Fire),
  /** The trigger whose fires were read: `''` until `triggers.history` answers, so a failed read claims nothing. */
  firesFor: Schema.String,
  /** The trigger whose switch waits for its confirmation; `''` when none does. */
  pending: Schema.String,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type TriggersModel = typeof TriggersModel.Type

const TriggersDef = Html.component({ name: 'Triggers', model: TriggersModel, message: TriggersMessage, events: IslandEvents })

/** `2026-11-26 18:02` in UTC: the same moment in every reader's browser. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** What a fire did, in the words the record uses: `fired`, `deduped`, `rateLimited`, … */
const outcomeText = (outcome: Fire['outcome']): string => (outcome === 'rateLimited' ? 'rate limited' : outcome === 'dryRun' ? 'dry run' : outcome)

/** One row: the state, the source's own summary, how often it fired, its switch, and its history. */
const triggerRow = TriggersDef.fragment((h, model: TriggersModel, trigger: Trigger) =>
  h.li
    .key(trigger.id)
    .attr('data-trigger', trigger.id)
    .attr('data-trigger-enabled', trigger.enabled ? 'on' : 'off')
    .class(styles.row)
    .children(
      h.div.class(styles.head).children(
        Button(h, { props: { type: 'button' }, onPress: TriggersMessage.ClickedHistory({ id: model.open === trigger.id ? '' : trigger.id }) })
          .attr('data-trigger-history', trigger.id)
          .attr('aria-expanded', String(model.open === trigger.id))
          .class(styles.facts)
          .children(
            h.span
              .attr('data-trigger-state', '')
              .class(styles.state)
              .children(trigger.enabled ? 'on' : 'off'),
            h.span.attr('data-trigger-summary', trigger.id).class(styles.summary).children(trigger.summary),
          ),
        h.span
          .class(styles.factsLine)
          .children(
            `${trigger.source.type} · ${TextKit.plural({ count: trigger.fires, one: 'fire' })}${trigger.lastFiredAt === null ? '' : ` · last ${moment(trigger.lastFiredAt)}`}`,
          ),
        h.div.class(styles.actions).children(
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: TriggersMessage.ClickedSwitch({ id: trigger.id }) })
            .attr('data-trigger-toggle', trigger.id)
            .attr('aria-label', `${trigger.enabled ? 'Disable' : 'Enable'} ${trigger.name}`)
            .class(buttonClasses.secondarySm)
            .children(trigger.enabled ? 'Disable' : 'Enable'),
        ),
      ),
      model.open === trigger.id
        ? h.div.attr('data-history', trigger.id).children(
            model.pending === trigger.id || model.firesFor !== trigger.id
              ? []
              : model.fires.length === 0
                ? h.p.attr('data-fire-empty', '').class(classes(settingsNote, styles.reason)).children('Nothing has fired yet.')
                : h.ul
                    .attr('data-fire-list', '')
                    .class(styles.history)
                    .children(
                      ...model.fires.map(f =>
                        h.li
                          .key(f.id)
                          .attr('data-fire', f.id)
                          .attr('data-fire-outcome', f.outcome)
                          .class(styles.fire)
                          .children(
                            h.span.class(styles.at).children(moment(f.at)),
                            h.span.class(styles.outcome).children(outcomeText(f.outcome)),
                            h.span.attr('data-fire-reason', f.id).class(styles.reason).children(f.reason),
                          ),
                      ),
                    ),
          )
        : [],
    ),
)

const open = (model: TriggersModel, id: string): TriggersModel =>
  id === '' ? { ...model, open: '', fires: [], firesFor: '' } : { ...model, open: id, fires: [], firesFor: '', busy: true }

export const TriggersNoDeps = TriggersDef.make({
  // A link names the trigger whose history is open: the panel opens it and reads the list and that history.
  init: $ =>
    $.set({ triggers: [], open: '', fires: [], firesFor: '', pending: '', notice: '', error: '', busy: true }).run(
      LoadTriggers.make({}),
      triggersUrl.load(values => TriggersMessage.OpenedByUrl({ id: values.trigger })),
    ),
  update: {
    Loaded: ($, { triggers }) => $.evolve({ triggers, busy: false, error: '' }),
    LoadedHistory: ($, { id, fires }) => $.evolve({ fires, firesFor: id, busy: false, error: '' }),
    // One confirmation at a time: choosing another row's switch asks about that row instead, and the same row's switch
    // again withdraws the question.
    ClickedSwitch: ($, { id }) => {
      const trigger = $.model.triggers.find(row => row.id === id)
      if (trigger === undefined) return $.evolve({})
      return $.evolve({ pending: id, notice: '' }).run(
        AskConfirm.make(
          trigger.enabled
            ? {
                title: `Disable ${trigger.name}?`,
                body: 'It stops firing; it and its history stay, and you can enable it again.',
                confirmLabel: 'Disable',
                danger: false,
              }
            : { title: `Enable ${trigger.name}?`, body: 'It fires on its source again from now on.', confirmLabel: 'Enable', danger: false },
        ),
      )
    },
    ClickedHistory: ($, { id }) => {
      // The row that is open closes it, whether the command names it or names nothing: one row's history at a time.
      const closing = id === '' || $.model.open === id
      return closing
        ? $.evolve(open($.model, '')).run(triggersUrl.save({ trigger: '' }))
        : $.evolve(open($.model, id)).run(triggersUrl.save({ trigger: id }), LoadHistory.make({ id }))
    },
    Cancelled: $ => $.evolve({ pending: '' }),
    Confirmed: $ => {
      const trigger = $.model.triggers.find(row => row.id === $.model.pending)
      if (trigger === undefined) return $.evolve({ pending: '' })
      return $.evolve({ pending: '', busy: true, error: '' }).run(SetEnabled.make({ id: trigger.id, enabled: !trigger.enabled }))
    },
    Switched: ($, { trigger }) =>
      $.evolve({
        busy: false,
        triggers: $.model.triggers.map(row => (row.id === trigger.id ? trigger : row)),
        notice: `${trigger.enabled ? 'Enabled' : 'Disabled'} ${trigger.name}.${trigger.enabled ? '' : ' It keeps its history.'}`,
        error: '',
      }),
    OpenedByUrl: ($, { id }) => $.evolve(open($.model, id)).run(...(id === '' ? [] : [LoadHistory.make({ id })])),
    Failed: ($, { message }) => $.evolve({ busy: false, pending: '', error: message }),
  },
  subscriptions: () => [
    // The open history is what a link carries, so Back and Forward are those choices again.
    Subscription.make('triggersUrl', triggersUrl.changes.pipe(Stream.map(values => TriggersMessage.OpenedByUrl({ id: values.trigger })))),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'triggers-panel')
      .attr('data-panel-page', '')
      .attr('aria-label', 'Triggers')
      .attr('aria-busy', String(model.busy))
      .class(classes(panelClasses.pageLane, phoneTargets))
      .children(
        PanelParts.header(h, { title: 'Triggers', count: model.triggers.length === 0 ? undefined : model.triggers.length }),
        model.error === '' ? h.p.attr('id', 'triggers-error') : h.p.attr('id', 'triggers-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === '' ? [] : h.p.attr('id', 'triggers-notice').attr('role', 'status').class(settingsNote).children(model.notice),
        model.triggers.length === 0
          ? // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
            model.error !== ''
            ? []
            : h.p
                .attr('id', 'triggers-empty')
                .class(settingsNote)
                .children('No trigger yet. Ask the agent to wake this thread on a timer, or add a project trigger file.')
          : h.ul
              .attr('id', 'triggers-list')
              .class(styles.list)
              .children(...model.triggers.map(trigger => triggerRow(h, model, trigger))),
      ),
})

/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const TriggersEvents = IslandEvents

/** Triggers on Effect UI: its Commands read and switch through the page's connection. */
export const Triggers = TriggersNoDeps.pipe(
  Component.provide([LoadTriggers.layer, LoadHistory.layer, SetEnabled.layer, AskConfirm.layer.pipe(Layer.provide(PageDialog.layer))]),
)

export default { component: Triggers, events: TriggersEvents } satisfies IslandModule
