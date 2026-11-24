import { HistoryEntry, PluginEvent, pluginsHistory, pluginsOutcomes, pluginsRevert, ReloadOutcome } from '@maocode/plugin-host'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import type { HtmlBuilder } from 'foldkit/html'
import { Bundle } from 'foldkit-bundle'
import { Button, Recipes } from 'foldkit-mixins-ui'
import { inlineError, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'

const Model = Schema.Struct({
  entries: Schema.Array(HistoryEntry),
  restoreFiles: Schema.Boolean,
  generation: Schema.Number,
  changed: Schema.Array(Schema.String),
  lastOutcome: Schema.NullOr(ReloadOutcome),
  error: Schema.String,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  ToggleRestoreFiles: {},
  LoadHistory: {},
  ReceivedHistory: { entries: Schema.Array(HistoryEntry) },
  Revert: { to: Schema.Number },
  Reverted: { outcome: ReloadOutcome },
  ReceivedOutcome: { event: PluginEvent },
  ReceivedGeneration: { generation: Schema.Number, changed: Schema.Array(Schema.String) },
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

const LoadHistory = Command.define('LoadHistory', {
  messages: [Message.ReceivedHistory, Message.Failed],
  execute: KernelClient.use(client => client.invoke(pluginsHistory, {})).pipe(
    Effect.map(entries => Message.ReceivedHistory({ entries })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  ),
})

const RevertEntry = Command.define('RevertEntry', {
  args: { to: Schema.Number, restoreFiles: Schema.Boolean },
  messages: [Message.Reverted, Message.Failed],
  execute: ({ to, restoreFiles }: { readonly to: number; readonly restoreFiles: boolean }) =>
    KernelClient.use(client => client.invoke(pluginsRevert, { to, restoreFiles })).pipe(
      Effect.map(outcome => Message.Reverted({ outcome })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const outcomeText = (outcome: ReloadOutcome): string => {
  switch (outcome._tag) {
    case 'Reloaded':
      return `Reloaded version ${outcome.entry} as generation ${outcome.generation}.`
    case 'Unchanged':
      return 'Nothing changed.'
    case 'Kept':
      return `Kept the previous version: ${outcome.reason}`
    case 'Reverted':
      return `Serving version ${outcome.entry}: ${outcome.reason}`
  }
}

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    ToggleRestoreFiles: () => ({ model: { ...model, restoreFiles: !model.restoreFiles } }),
    LoadHistory: () => ({ model, commands: [LoadHistory()] }),
    ReceivedHistory: ({ entries }) => ({ model: { ...model, entries, error: '' } }),
    Revert: ({ to }) => ({ model, commands: [RevertEntry({ to, restoreFiles: model.restoreFiles })] }),
    Reverted: ({ outcome }) => ({ model: { ...model, lastOutcome: outcome, error: '' }, commands: [LoadHistory()] }),
    ReceivedOutcome: ({ event }) => ({ model: { ...model, lastOutcome: event.outcome }, commands: [LoadHistory()] }),
    ReceivedGeneration: ({ generation, changed }) => ({ model: { ...model, generation, changed } }),
    Failed: ({ message: error }) => ({ model: { ...model, error } }),
  })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    outcomes: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(pluginsOutcomes, {})))).pipe(
            Stream.map(event => Message.ReceivedOutcome({ event })),
            Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
          ),
      },
    ),
    generations: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
            Stream.map(info => Message.ReceivedGeneration({ generation: info.id, changed: info.changes.changed })),
            Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
          ),
      },
    ),
  }))

const RevertStyle = Recipes.Button.style({ variant: 'outline', tone: 'neutral', size: 'sm' })

const pillBase = { paddingBlock: 0, $raw: { paddingInline: '7px' }, borderRadius: 'full', fontSize: '2xs', fontWeight: 'medium' } as const

const pills = {
  active: css.class(pillBase, { backgroundColor: 'success-subtle', color: 'success-ink' }),
  other: css.class(pillBase, { backgroundColor: 'bg-muted', color: 'fg-muted' }),
}

const styles = {
  facts: css.class({
    display: 'grid',
    gridTemplateColumns: 'max-content 1fr',
    rowGap: 0.5,
    columnGap: 2,
    margin: 0,
    fontSize: 'md',
    '& dt': { color: 'fg-muted' },
    '& dd': { margin: 0, fontVariantNumeric: 'tabular-nums' },
  }),
  checkboxRow: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    minHeight: '36px',
    fontSize: 'md',
    cursor: 'pointer',
    '& input': { width: '16px', height: '16px', margin: 0, accentColor: 'accent' },
  }),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1.5,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  rowText: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0, fontSize: 'md' }),
  status: css.class({ display: 'inline-flex', alignItems: 'center', gap: 1, fontWeight: 'medium' }),
}

const entryView = (entry: HistoryEntry, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    entry.id,
    [h.Class(styles.row)],
    [
      h.div(
        [h.Class(styles.rowText)],
        [
          h.span(
            [h.Class(styles.status)],
            [
              `Version ${entry.id}`,
              h.span([h.Class(entry.status === 'active' ? pills.active : pills.other), h.DataAttribute('status', entry.status)], [entry.status]),
            ],
          ),
          ...(entry.reason === undefined ? [] : [h.span([h.Class(settingsNote)], [entry.reason])]),
        ],
      ),
      Button.view(
        {
          label: 'Revert',
          style: RevertStyle,
          disabled: entry.status === 'active',
          onClick: Message.Revert({ to: entry.id }),
          attributes: { button: [h.Id(`revert-${entry.id}`)] },
        },
        h,
      ),
    ],
  )

const view = defineView<Model, Message>((model, h) =>
  h.section(
    [h.Id('plugins'), h.Class(settingsPanel)],
    [
      h.dl(
        [h.Class(styles.facts)],
        [
          h.dt([], ['Generation']),
          h.dd([h.Id('plugin-generation')], [String(model.generation)]),
          ...(model.changed.length === 0 ? [] : [h.dt([], ['Changed']), h.dd([h.Id('generation-changes')], [model.changed.join(', ')])]),
        ],
      ),
      h.label(
        [h.Class(styles.checkboxRow), h.For('restore-files')],
        [
          h.input([h.Type('checkbox'), h.Id('restore-files'), h.Checked(model.restoreFiles), h.OnClick(Message.ToggleRestoreFiles())]),
          'Restore plugin files on disk when reverting',
        ],
      ),
      model.entries.length === 0
        ? h.p([h.Id('plugins-empty'), h.Class(settingsNote)], ['No plugin versions loaded from the home plugin directory.'])
        : h.ul(
            [h.Id('plugin-history'), h.Class(styles.list)],
            model.entries.map(entry => entryView(entry, h)),
          ),
      model.lastOutcome === null ? h.p([h.Id('plugin-outcome')], []) : h.p([h.Id('plugin-outcome'), h.Class(settingsNote)], [outcomeText(model.lastOutcome)]),
      model.error === '' ? h.p([h.Id('plugins-error')], []) : h.p([h.Id('plugins-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
    ],
  ),
)

/** Plugin history as a UI contribution: the load attempts, automatic/raw reverts, and the generation the page sees. */
export const Plugins = Bundle.make('Plugins', {
  Model,
  Message,
  init: () => ({
    model: { entries: [], restoreFiles: false, generation: 0, changed: [], lastOutcome: null, error: '' },
    commands: [LoadHistory()],
  }),
  update,
  subscriptions,
  view,
})

export type PluginsModel = Model
