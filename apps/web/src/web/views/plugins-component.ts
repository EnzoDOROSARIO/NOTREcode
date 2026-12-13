import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { HistoryEntry, PluginEvent, pluginsHistory, pluginsOutcomes, pluginsRevert, ReloadOutcome } from '@notrecode/plugin-host/contracts'
import { Effect, Schema, Stream } from 'effect'
import { inlineError, settingsNote, settingsPanel } from '@notrecode/web-plugin/design'
import { css } from '@notrecode/design/css'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'

/**
 * Settings › Plugins' "Plugin file versions": the plugin history (`plugins.history`), the outcomes a reload reports
 * (`plugins.outcomes`), the generation the page sees and `plugins.revert` as an Effect UI island (`effect-ui/island.ts`).
 * It reads its own data through kernel operations, so the shell hands it no props (`plans/30-effect-ui.md`, phase 1).
 */
export const PluginsMessage = UiSchema.TaggedEnum({
  ToggleRestoreFiles: {},
  LoadedHistory: { entries: Schema.Array(HistoryEntry) },
  ClickedRevert: { to: Schema.Number },
  Reverted: { outcome: ReloadOutcome },
  ReceivedOutcome: { event: PluginEvent },
  ReceivedGeneration: { generation: Schema.Number, changed: Schema.Array(Schema.String) },
  ClickedInstall: {},
  Failed: { message: Schema.String },
})

/** What the island tells the page: its empty list's "Install a plugin" opens the manager's install form. */
export const PluginsEvents = UiSchema.TaggedEnum({ RequestedInstall: {} })

/** The load attempts, automatic/raw reverts: the history, read again after every outcome and revert. */
export class LoadHistory extends Command.Service<LoadHistory>()('plugins/LoadHistory', {
  args: {},
  success: PluginsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(pluginsHistory, {}).pipe(
          Effect.match({
            onSuccess: entries => PluginsMessage.LoadedHistory({ entries }),
            onFailure: error => PluginsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Serve a previous plugin version again; `restoreFiles` writes that version's files back to disk first. */
export class RevertEntry extends Command.Service<RevertEntry>()('plugins/RevertEntry', {
  args: { to: Schema.Number, restoreFiles: Schema.Boolean },
  success: PluginsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ to, restoreFiles }) =>
        client.invoke(pluginsRevert, { to, restoreFiles }).pipe(
          Effect.match({
            onSuccess: outcome => PluginsMessage.Reverted({ outcome }),
            onFailure: error => PluginsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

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

const pillBase = { paddingBlock: 0, $raw: { paddingInline: '7px' }, borderRadius: 'xs', fontSize: '2xs', fontWeight: 'medium' } as const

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

const PluginsDef = Html.component({
  name: 'Plugins',
  model: Schema.Struct({
    entries: Schema.Array(HistoryEntry),
    restoreFiles: Schema.Boolean,
    generation: Schema.Number,
    changed: Schema.Array(Schema.String),
    lastOutcome: Schema.NullOr(ReloadOutcome),
    error: Schema.String,
  }),
  message: PluginsMessage,
  events: PluginsEvents,
})

/** One attempt to serve a set of plugin files: its version, its status, its reason and a revert to it. */
const entryRow = PluginsDef.fragment((h, entry: HistoryEntry) =>
  h.li
    .key(String(entry.id))
    .class(styles.row)
    .children(
      h.div.class(styles.rowText).children(
        h.span.class(styles.status).children(
          `Version ${entry.id}`,
          h.span
            .class(entry.status === 'active' ? pills.active : pills.other)
            .attr('data-status', entry.status)
            .children(entry.status),
        ),
        ...(entry.reason === undefined ? [] : [h.span.class(settingsNote).children(entry.reason)]),
      ),
      Button(h, { props: { type: 'button', disabled: entry.status === 'active' }, onPress: PluginsMessage.ClickedRevert({ to: entry.id }) })
        .attr('id', `revert-${entry.id}`)
        .class(buttonClasses.secondarySm)
        .children('Revert'),
    ),
)

export const PluginsNoDeps = PluginsDef.make({
  init: $ => $.set({ entries: [], restoreFiles: false, generation: 0, changed: [], lastOutcome: null, error: '' }).run(LoadHistory.make()),
  update: {
    ToggleRestoreFiles: $ => $.evolve({ restoreFiles: on => !on }),
    LoadedHistory: ($, { entries }) => $.evolve({ entries, error: '' }),
    ClickedRevert: ($, { to }) => $.run(RevertEntry.make({ to, restoreFiles: $.model.restoreFiles })),
    Reverted: ($, { outcome }) => $.evolve({ lastOutcome: outcome, error: '' }).run(LoadHistory.make()),
    ReceivedOutcome: ($, { event }) => $.evolve({ lastOutcome: event.outcome, error: '' }).run(LoadHistory.make()),
    ReceivedGeneration: ($, { generation, changed }) => $.evolve({ generation, changed }),
    ClickedInstall: $ => $.emit(PluginsEvents.RequestedInstall()),
    Failed: ($, { message }) => $.evolve({ error: message }),
  },
  subscriptions: () => [
    // A reload reports its outcome, and the page's generation moves with it: both are the signal to read the history again.
    Subscription.make(
      'outcomes',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(pluginsOutcomes, {})))).pipe(
        Stream.map(event => PluginsMessage.ReceivedOutcome({ event })),
        Stream.catch(error => Stream.make(PluginsMessage.Failed({ message: describeError(error) }))),
      ),
    ),
    Subscription.make(
      'generations',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
        Stream.map(info => PluginsMessage.ReceivedGeneration({ generation: info.id, changed: info.changes.changed })),
        Stream.catch(error => Stream.make(PluginsMessage.Failed({ message: describeError(error) }))),
      ),
    ),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'plugins')
      .class(settingsPanel)
      .children(
        h.dl
          .class(styles.facts)
          .children(
            h.dt.children('Generation'),
            h.dd.attr('id', 'plugin-generation').children(String(model.generation)),
            ...(model.changed.length === 0 ? [] : [h.dt.children('Changed'), h.dd.attr('id', 'generation-changes').children(model.changed.join(', '))]),
          ),
        h.label
          .class(styles.checkboxRow)
          .attr('for', 'restore-files')
          .children(
            h.input.attr('type', 'checkbox').attr('id', 'restore-files').checked(model.restoreFiles).on('click', PluginsMessage.ToggleRestoreFiles()),
            'Restore plugin files on disk when reverting',
          ),
        model.entries.length === 0
          ? h.div.attr('id', 'plugins-empty-block').children(
              h.p.attr('id', 'plugins-empty').class(settingsNote).children('No plugin versions loaded from the home plugin directory.'),
              // Nothing loaded: installing one is what puts a version there.
              Button(h, { props: { type: 'button' }, onPress: PluginsMessage.ClickedInstall() })
                .attr('id', 'plugins-install')
                .class(buttonClasses.primarySm)
                .children('Install a plugin'),
            )
          : h.ul
              .attr('id', 'plugin-history')
              .class(styles.list)
              .children(...model.entries.map(entry => entryRow(h, entry))),
        model.lastOutcome === null
          ? h.p.attr('id', 'plugin-outcome')
          : h.p.attr('id', 'plugin-outcome').class(settingsNote).children(outcomeText(model.lastOutcome)),
        model.error === '' ? h.p.attr('id', 'plugins-error') : h.p.attrs({ id: 'plugins-error', role: 'alert' }).class(inlineError).children(model.error),
      ),
})

/** Plugin versions on Effect UI: its Commands read and revert through the page's connection, provided by the island. */
export const Plugins = PluginsNoDeps.pipe(Component.provide([LoadHistory.layer, RevertEntry.layer]))
