import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Fire, Trigger, triggersDisable, triggersEnable, triggersHistory, triggersList } from '@maocode/triggers/contracts'
import { Effect, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, settingsNote, settingsPanel } from '../../design/common.ts'
import { css } from '../../design/css.ts'
import { IslandEvents } from '../../effect-ui/island.ts'
import { describeError } from '../../errors.ts'
import { KernelClient } from '../../kernel-client.ts'
import { PageUrl } from '../../url-state.ts'
import { buttonClasses } from '../../ui/button-classes.ts'

/**
 * Settings › Triggers: every trigger this installation has, its history, and a confirmed switch. The thread header's
 * wake menu (`views/wake-menu-component.ts`) lists one thread's wakes only, so a trigger created by `mao wake`, a project
 * trigger file or another thread had no place in the web UI until this section. It lists (`triggers.list`), reads one
 * trigger's fires (`triggers.history`) and switches one (`triggers.enable` / `triggers.disable`); firing, creating and
 * removing stay on the CLI and the agent until they have a surface of their own. An Effect UI island
 * (`effect-ui/island.ts`) opened as a Settings tab; the trigger whose history is open is the URL's `trigger`
 * (`url-state.ts`), so a reload or a link opens the same one.
 */

/** The fires one trigger's history shows: enough to see a nightly run's week, short enough for a phone. */
const historySize = 20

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
  state: css.class({ color: 'fg-muted', fontSize: 'xs', textTransform: 'uppercase', letterSpacing: 'open', whiteSpace: 'nowrap', flexShrink: 0 }),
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
  outcome: css.class({ color: 'fg-muted', fontSize: 'xs', textTransform: 'uppercase', letterSpacing: 'open', whiteSpace: 'nowrap' }),
  reason: css.class({ flex: '1 1 200px', minWidth: '0px' }),
  confirm: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    marginBottom: 1.25,
    marginInline: 1.75,
    paddingBlock: 1.25,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'danger',
    borderRadius: 'md',
  }),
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
            `${trigger.source.type} · ${trigger.fires} fire${trigger.fires === 1 ? '' : 's'}${trigger.lastFiredAt === null ? '' : ` · last ${moment(trigger.lastFiredAt)}`}`,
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
      model.pending === trigger.id ? confirmView(h, trigger) : [],
    ),
)

/** The confirmation: one switch, named, and nothing changes until the user answers it. */
const confirmView = TriggersDef.fragment((h, trigger: Trigger) =>
  h.div
    .attr('data-confirm', trigger.id)
    .attr('role', 'alertdialog')
    .attr('aria-label', `${trigger.enabled ? 'Disable' : 'Enable'} ${trigger.name}`)
    .class(styles.confirm)
    .children(
      h.p
        .class(settingsNote)
        .children(
          trigger.enabled
            ? `Disable ${trigger.name}? It stops firing; it and its history stay, and you can enable it again.`
            : `Enable ${trigger.name}? It fires on its source again from now on.`,
        ),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: false }, onPress: TriggersMessage.Confirmed() })
          .attr('data-action', 'confirm')
          .class(buttonClasses.secondarySm)
          .children(trigger.enabled ? 'Disable' : 'Enable'),
        Button(h, { props: { type: 'button' }, onPress: TriggersMessage.Cancelled() })
          .attr('data-action', 'cancel')
          .class(buttonClasses.ghostXs)
          .children('Cancel'),
      ),
    ),
)

const open = (model: TriggersModel, id: string): TriggersModel =>
  id === '' ? { ...model, open: '', fires: [], firesFor: '' } : { ...model, open: id, fires: [], firesFor: '', busy: true }

export const TriggersNoDeps = TriggersDef.make({
  init: $ => {
    // A link names the trigger whose history is open: the panel opens it and reads the list and that history.
    const id = PageUrl.read().trigger
    return $.set({ triggers: [], open: id, fires: [], firesFor: '', pending: '', notice: '', error: '', busy: true }).run(
      LoadTriggers.make({}),
      ...(id === '' ? [] : [LoadHistory.make({ id })]),
    )
  },
  update: {
    Loaded: ($, { triggers }) => $.evolve({ triggers, busy: false, error: '' }),
    LoadedHistory: ($, { id, fires }) => $.evolve({ fires, firesFor: id, busy: false, error: '' }),
    // One confirmation at a time: choosing another row's switch asks about that row instead, and the same row's switch
    // again withdraws the question.
    ClickedSwitch: ($, { id }) => $.evolve({ pending: $.model.pending === id ? '' : id, notice: '' }),
    ClickedHistory: ($, { id }) => {
      // The row that is open closes it, whether the command names it or names nothing: one row's history at a time.
      const closing = id === '' || $.model.open === id
      PageUrl.write({ trigger: closing ? null : id })
      return closing ? $.evolve(open($.model, '')) : $.evolve(open($.model, id)).run(LoadHistory.make({ id }))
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
    Subscription.make(
      'triggersUrl',
      typeof window === 'undefined'
        ? Stream.empty
        : Stream.fromEventListener<PopStateEvent>(window, 'popstate').pipe(Stream.map(() => TriggersMessage.OpenedByUrl({ id: PageUrl.read().trigger }))),
    ),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'triggers-panel')
      .attr('aria-busy', String(model.busy))
      .class(classes(settingsPanel, phoneTargets))
      .children(
        model.error === '' ? h.p.attr('id', 'triggers-error') : h.p.attr('id', 'triggers-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === '' ? [] : h.p.attr('id', 'triggers-notice').attr('role', 'status').class(settingsNote).children(model.notice),
        model.triggers.length === 0
          ? // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
            model.error !== ''
            ? []
            : h.p
                .attr('id', 'triggers-empty')
                .class(settingsNote)
                .children('No trigger yet. The thread header’s “Wake me when…” menu, `mao wake <thread> on timer 30m` or a project trigger file creates one.')
          : h.ul
              .attr('id', 'triggers-list')
              .class(styles.list)
              .children(...model.triggers.map(trigger => triggerRow(h, model, trigger))),
      ),
})

/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const TriggersEvents = IslandEvents

/** Triggers on Effect UI: its Commands read and switch through the page's connection. */
export const Triggers = TriggersNoDeps.pipe(Component.provide([LoadTriggers.layer, LoadHistory.layer, SetEnabled.layer]))
