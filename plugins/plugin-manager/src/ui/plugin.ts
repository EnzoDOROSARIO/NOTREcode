import { Command, Component, Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, IslandParams, type IslandModule } from '@maocode/web-plugin'
import { MermaidDiagram, MermaidDocument } from '@maocode/web-plugin/diagram-frame'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { settingsNote } from '@maocode/web-plugin/design'
import { pluginSettings } from '@maocode/web-plugin/settings-form'
import { describeError } from '@maocode/web-plugin/errors'
import { panelClasses, PanelParts } from '@maocode/web-plugin/panel'
import { settingsCategoryTitles } from '@maocode/runtime-contracts/settings-category'
import { Effect, Layer, Schema } from 'effect'
import { HistoryEntry, pluginsHistory, pluginsRevert } from '@maocode/plugin-host/contracts'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { ChangeNote, PluginAnatomy, PluginDetail, PluginUiReach, pluginsAnatomy, pluginsAsset, pluginsInfo, pluginsWhatsNew } from '../contracts.ts'
import { PluginVersions } from '../plugin-versions.ts'
import { type AnatomyColumn, AnatomyCard } from './anatomy-card.ts'

/**
 * One plugin as a dock panel (VS Code's extension editor, JetBrains' plugin details): a header with its name, version,
 * area and status, and tabs for what it is made of. Each tab is generated from `plugins.info` and `plugins.anatomy`, never
 * written by hand, and a tab with nothing to say is left out. Two panels of this kind keep their own plugin and tab
 * (AGENTS.md, Writing plugins 7): the plugin is the panel's `plugin` param, the tab is the panel's own Model.
 */

export const PluginTab = Schema.Literals(['overview', 'settings', 'contributions', 'dependencies', 'permissions', 'versions'])
export type PluginTab = typeof PluginTab.Type

export const PluginPanelMessage = UiSchema.TaggedEnum({
  Loaded: { detail: PluginDetail, anatomy: PluginAnatomy },
  Failed: { message: Schema.String },
  Retried: {},
  ChoseTab: { tab: PluginTab },
  /** The Anatomy card's Diagram toggle: the same graph as a mermaid flowchart. */
  ToggledDiagram: {},
  /** A folded group of the Anatomy card opened, or closed again. */
  ToggledGroup: { group: Schema.String },
  /** One screenshot's bytes arrived, as a `data:` URL the frame shows. */
  ShotLoaded: { file: Schema.String, src: Schema.String },
  /** The carousel's previous or next screenshot (its buttons, or the arrow keys on it). */
  ChoseShot: { step: Schema.Literals([-1, 1]) },
  /** The carousel's desktop / phone switch, when the plugin has both. */
  ChoseSurface: { surface: Schema.Literals(['desktop', 'phone']) },
  /** Its change notes (newest first, with the versions not read yet) and, for a plugin file, its recorded versions. */
  VersionsLoaded: { notes: Schema.Array(ChangeNote), unread: Schema.Array(Schema.String), entries: Schema.Array(HistoryEntry) },
  ClickedRevert: { to: Schema.Number },
  ConfirmedRevert: { to: Schema.Number },
  DeclinedRevert: {},
  /** Contributions' Show or Open on one UI item: outlined where it lives, or opened. */
  PressedReach: { reach: PluginUiReach },
  /** A plugin that uses this one, opened in its own panel. */
  OpenedPlugin: { id: Schema.String },
})
export type PluginPanelMessage = typeof PluginPanelMessage.Type

/** `plugins.info` and `plugins.anatomy` for the panel's plugin, read together. */
export class LoadPlugin extends Command.Service<LoadPlugin>()('plugin-panel/LoadPlugin', {
  args: {},
  success: PluginPanelMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const id = (yield* IslandParams)['plugin'] ?? ''
      return () =>
        id === ''
          ? Effect.succeed(PluginPanelMessage.Failed({ message: 'This panel names no plugin: open it from Settings › Plugins.' }))
          : Effect.all([client.invoke(pluginsInfo, { id }), client.invoke(pluginsAnatomy, { id })], { concurrency: 2 }).pipe(
              Effect.match({
                onSuccess: ([detail, anatomy]) => PluginPanelMessage.Loaded({ detail, anatomy }),
                onFailure: error => PluginPanelMessage.Failed({ message: describeError(error) }),
              }),
            )
    }),
  )
}

/** One declared screenshot, read through `plugins.asset` (never a path the page builds). */
export class LoadShot extends Command.Service<LoadShot>()('plugin-panel/LoadShot', {
  args: { id: Schema.String, file: Schema.String },
  success: PluginPanelMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, file }: { readonly id: string; readonly file: string }) =>
        client.invoke(pluginsAsset, { id, file }).pipe(
          Effect.match({
            onSuccess: asset => PluginPanelMessage.ShotLoaded({ file, src: `data:${asset.mediaType};base64,${asset.base64}` }),
            onFailure: error => PluginPanelMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/**
 * The plugin's change notes from `plugins.whatsNew` (every one since the first release, and the ones not read yet), and
 * for a plugin file its versions from `plugins.history`. A read only: marking notes read stays the What's new panel's.
 */
export class LoadVersions extends Command.Service<LoadVersions>()('plugin-panel/LoadVersions', {
  args: { id: Schema.String, hot: Schema.Boolean },
  success: PluginPanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, hot }: { readonly id: string; readonly hot: boolean }) =>
        Effect.all(
          [
            client.invoke(pluginsWhatsNew, { since: '0.0.0' }),
            client.invoke(pluginsWhatsNew, {}),
            hot ? client.invoke(pluginsHistory, {}) : Effect.succeed([]),
          ],
          { concurrency: 3 },
        ).pipe(
          Effect.match({
            onSuccess: ([all, unread, entries]) =>
              PluginPanelMessage.VersionsLoaded({
                notes: all.notes.filter(note => note.plugin === id),
                unread: unread.notes.filter(note => note.plugin === id).map(note => note.version),
                entries,
              }),
            onFailure: error => PluginPanelMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Reverting changes what every caller of the plugin's operations gets: a person says yes first. */
export class AskRevertVersion extends Command.Service<AskRevertVersion>()('plugin-panel/AskRevertVersion', {
  args: { id: Schema.String, to: Schema.Number },
  success: PluginPanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ id, to }: { readonly id: string; readonly to: number }) =>
        askPerson<PluginPanelMessage>(dialogs, {
          plugin: 'plugin-manager',
          title: 'Revert to this version?',
          body: `${id} serves version ${to} again, and its file is written back so a restart keeps it.`,
          confirmLabel: 'Revert',
          tone: 'primary',
          yes: PluginPanelMessage.ConfirmedRevert({ to }),
          no: PluginPanelMessage.DeclinedRevert(),
          busy: message => PluginPanelMessage.Failed({ message }),
        })
    }),
  )
}

/** `plugins.revert`, files written back; the panel reads the plugin again after it. */
export class RevertVersion extends Command.Service<RevertVersion>()('plugin-panel/RevertVersion', {
  args: { to: Schema.Number },
  success: PluginPanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ to }: { readonly to: number }) =>
        client.invoke(pluginsRevert, { to, restoreFiles: true }).pipe(
          Effect.match({
            onSuccess: () => PluginPanelMessage.Retried(),
            onFailure: error => PluginPanelMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const PluginPanelModel = Schema.Struct({
  tab: PluginTab,
  detail: Schema.NullOr(PluginDetail),
  anatomy: Schema.NullOr(PluginAnatomy),
  error: Schema.String,
  diagram: Schema.Boolean,
  /** The folded groups a person opened. */
  opened: Schema.Array(Schema.String),
  surface: Schema.Literals(['desktop', 'phone']),
  /** The screenshot shown, by its place among the surface's. */
  shot: Schema.Number,
  /** The screenshots read so far, by file. */
  shots: Schema.Record(Schema.String, Schema.String),
  notes: Schema.Array(ChangeNote),
  unread: Schema.Array(Schema.String),
  entries: Schema.Array(HistoryEntry),
})
type PluginPanelModel = typeof PluginPanelModel.Type

const tabTitles = {
  overview: 'Overview',
  settings: 'Settings',
  contributions: 'Contributions',
  dependencies: 'Dependencies',
  permissions: 'Permissions',
  versions: 'Versions',
} satisfies Record<PluginTab, string>

/** The tabs with something to show, Overview always first (VS Code hides an extension's empty Feature Contributions). */
/** This plugin's file versions, newest first: only a plugin file has recorded versions. */
const versionsOf = (model: Pick<PluginPanelModel, 'entries'>, detail: PluginDetail) =>
  detail.kind === 'hot' ? PluginVersions.versionsOf(model.entries, PluginVersions.fileOfPlugin(model.entries, detail.version)) : []

const tabsOf = (detail: PluginDetail, anatomy: PluginAnatomy, model: Pick<PluginPanelModel, 'entries' | 'notes'>): ReadonlyArray<PluginTab> =>
  PluginTab.literals.filter(tab => {
    switch (tab) {
      case 'overview':
        return true
      case 'settings':
        return detail.configurable
      case 'contributions':
        return anatomy.operations.length + anatomy.contributions.length + anatomy.ui.length + anatomy.cli.length + anatomy.tui.length > 0
      case 'dependencies':
        return anatomy.requires.length + anatomy.dependents.turnsOff.length + anatomy.dependents.degrades.length > 0
      case 'permissions':
        return detail.permissions.length + detail.calls.length > 0 || detail.placement !== 'local'
      case 'versions':
        return model.notes.length > 0 || versionsOf(model, detail).length > 0
    }
  })

const statusWords = { enabled: 'On', 'settings-only': 'Settings only', disabled: 'Off', failed: 'Failed', pending: 'Pending' } satisfies Record<
  PluginDetail['status'],
  string
>

const styles = {
  facts: css.class({
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    columnGap: 2,
    rowGap: 0.5,
    margin: 0,
    fontSize: 'sm',
    '& dt': { color: 'fg-muted' },
    '& dd': { margin: 0, overflowWrap: 'anywhere' },
  }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1, margin: 0 }),
  sectionTitle: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'semibold' }),
  rows: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none', fontSize: 'sm', overflowWrap: 'anywhere' }),
  mono: css.class({ fontFamily: 'mono', fontSize: 'xs' }),
  muted: css.class({ color: 'fg-muted' }),
  tabs: css.class({ overflowX: 'auto', maxWidth: '100%' }),
  // Three columns needs → plugin → reaches; one under the other on a phone (plans/work/plugins-page.md §4.1).
  card: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)',
    gap: 1.5,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    phone: { gridTemplateColumns: 'minmax(0, 1fr)' },
  }),
  column: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
  columnTitle: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  core: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    padding: 1,
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
  }),
  coreName: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  groupTitle: css.class({ margin: 0, fontSize: 'xs', fontWeight: 'medium', color: 'fg-muted' }),
  chips: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    fontFamily: 'mono',
    fontSize: 'xs',
    overflowWrap: 'anywhere',
  }),
  cardHead: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }),
  // Raycast's fixed 16:10 frame: a screenshot never moves the page when the next one loads.
  frame: css.class({
    display: 'block',
    width: '100%',
    aspectRatio: '16 / 10',
    objectFit: 'contain',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-muted',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
  }),
  phoneFrame: css.class({ aspectRatio: '390 / 844', maxHeight: '520px', marginInline: 'auto' }),
  shotBar: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }),
  diagram: css.class({ display: 'block', width: '100%', height: '360px', borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg' }),
  body: css.class({ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }),
  count: css.class({ marginInlineStart: '6px', color: 'fg-subtle', fontSize: 'xs', fontWeight: 'normal', fontVariantNumeric: 'tabular-nums' }),
  // One UI item a row: its name, where it lives, then Show or Open (Chrome's extension details rows, VS Code's tables).
  reaches: css.class({ display: 'flex', flexDirection: 'column', margin: 0, padding: 0, listStyle: 'none', fontSize: 'sm' }),
  reach: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, auto) 64px',
    alignItems: 'center',
    columnGap: 1.5,
    minHeight: '32px',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    '&:first-child': { borderTopWidth: 0 },
    phone: { minHeight: '44px' },
  }),
  reachTitle: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', justifySelf: 'start' }),
  area: css.class({ alignSelf: 'flex-start', gap: 1 }),
  // A folded area's ▸, turned while it is open (the Settings overrides' and Finder's disclosure).
  chevron: css.class({
    color: 'fg-subtle',
    fontSize: 'xs',
    '&::before': { content: '"▸"' },
    transitionProperty: 'transform',
    transitionDuration: 'fast',
    '[aria-expanded="true"] > &': { transform: 'rotate(90deg)' },
  }),
  indent: css.class({ paddingInlineStart: '12px' }),
}

const PluginPanelDef = Html.component({ name: 'PluginPanel', model: PluginPanelModel, message: PluginPanelMessage, events: IslandEvents })

const listSection = PluginPanelDef.fragment(
  (h, _model: PluginPanelModel, options: { readonly id: string; readonly title: string; readonly rows: ReadonlyArray<string>; readonly mono?: boolean }) =>
    options.rows.length === 0
      ? null
      : h.section
          .attr('data-plugin-section', options.id)
          .class(styles.section)
          .children(
            h.h2.class(styles.sectionTitle).children(options.title),
            h.ul.class(options.mono === true ? `${styles.rows} ${styles.mono}` : styles.rows).children(...options.rows.map(row => h.li.key(row).children(row))),
          ),
)

const columnTitles = { needs: 'Needs', plugin: '', reaches: 'Reaches' } satisfies Record<AnatomyColumn, string>

const groupView = PluginPanelDef.fragment((h, model: PluginPanelModel, group: ReturnType<typeof AnatomyCard.groups>[number], folds: boolean) => {
  const folded = folds && !model.opened.includes(group.id)
  return h.div
    .key(group.id)
    .attr('data-anatomy-group', group.id)
    .class(styles.group)
    .children(
      group.title === '' ? null : h.p.class(styles.groupTitle).children(group.title),
      folds
        ? h.button
            .attr('type', 'button')
            .attr('data-anatomy-expand', group.id)
            .attr('aria-expanded', String(!folded))
            .class(buttonClasses.ghostXs)
            .on('click', () => PluginPanelMessage.ToggledGroup({ group: group.id }))
            .children(`${group.items.length} ${group.noun}`)
        : null,
      folded ? null : h.ul.class(styles.chips).children(...group.items.map(item => h.li.key(item).children(item))),
    )
})

/** The generated picture of a plugin (§4.1): needs → plugin → reaches, or the same graph as a mermaid flowchart. */
const anatomyView = PluginPanelDef.fragment((h, model: PluginPanelModel, anatomy: PluginAnatomy) => {
  const groups = AnatomyCard.groups(anatomy)
  const folds = AnatomyCard.folds(anatomy)
  const column = (id: AnatomyColumn) =>
    h.div
      .attr('data-anatomy-column', id)
      .class(id === 'plugin' ? `${styles.column} ${styles.core}` : styles.column)
      .children(
        id === 'plugin' ? h.p.class(styles.coreName).children(anatomy.name) : h.p.class(styles.columnTitle).children(columnTitles[id]),
        ...groups.filter(group => group.column === id).map(group => groupView(h, model, group, folds)),
      )
  const source = AnatomyCard.mermaid(anatomy)
  return h.section
    .attr('id', 'plugin-anatomy')
    .class(styles.section)
    .children(
      h.div.class(styles.cardHead).children(
        h.h2.class(styles.sectionTitle).children('Anatomy'),
        AnatomyCard.diagramOffered(anatomy)
          ? h.button
              .attr('type', 'button')
              .attr('id', 'plugin-anatomy-diagram')
              .attr('aria-pressed', String(model.diagram))
              .class(buttonClasses.ghostSm)
              .on('click', () => PluginPanelMessage.ToggledDiagram())
              .children('Diagram')
          : null,
      ),
      model.diagram && AnatomyCard.diagramOffered(anatomy)
        ? h.iframe
            .key(`mermaid:${source}`)
            .attr('aria-label', `${anatomy.name} anatomy`)
            .attr('sandbox', '')
            .attr('referrerpolicy', 'no-referrer')
            .attr('data-anatomy-mermaid', '')
            .attr('srcdoc', MermaidDocument.code(source))
            .class(styles.diagram)
            .onMount(MermaidDiagram({ source }).pipe(Mount.map(() => Component.noop)))
        : h.div.attr('data-anatomy', '').class(styles.card).children(column('needs'), column('plugin'), column('reaches')),
    )
})

/** The surface's screenshots, in declared order. */
const shotsOf = (detail: PluginDetail, surface: 'desktop' | 'phone') => detail.gallery.filter(each => each.surface === surface)

/** The surface a plugin's screenshots open on: desktop when it has any. */
const firstSurface = (detail: PluginDetail) => (detail.gallery.some(each => each.surface === 'desktop') ? 'desktop' : 'phone')

/** The plugin's own screenshots (Raycast Store): one at a time in a fixed frame, its caption, arrows and the surface. */
const carouselView = PluginPanelDef.fragment((h, model: PluginPanelModel, detail: PluginDetail) => {
  const shots = shotsOf(detail, model.surface)
  const shown = shots[model.shot]
  const src = shown === undefined ? undefined : model.shots[shown.file]
  const surfaces = new Set(detail.gallery.map(each => each.surface))
  return h.section
    .attr('id', 'plugin-shots')
    .class(styles.section)
    .children(
      surfaces.size > 1
        ? PanelParts.segmented(h, {
            label: 'Screenshots of',
            value: model.surface,
            options: [
              { value: 'desktop', label: 'Desktop' },
              { value: 'phone', label: 'Phone' },
            ],
            onPick: value => PluginPanelMessage.ChoseSurface({ surface: value === 'phone' ? 'phone' : 'desktop' }),
            marker: 'data-shot-surface',
          })
        : null,
      src === undefined
        ? h.div.class(model.surface === 'phone' ? `${styles.frame} ${styles.phoneFrame}` : styles.frame).attr('aria-busy', 'true')
        : h.img
            .attr('id', 'plugin-shot')
            .attr('src', src)
            .attr('alt', shown?.caption ?? '')
            .attr('tabindex', '0')
            .class(model.surface === 'phone' ? `${styles.frame} ${styles.phoneFrame}` : styles.frame)
            .on('keydown', ({ key }) =>
              key === 'ArrowLeft' ? PluginPanelMessage.ChoseShot({ step: -1 }) : key === 'ArrowRight' ? PluginPanelMessage.ChoseShot({ step: 1 }) : undefined,
            ),
      h.div.class(styles.shotBar).children(
        h.button
          .attr('type', 'button')
          .attr('id', 'plugin-shot-previous')
          .attr('aria-label', 'Previous screenshot')
          .class(buttonClasses.secondarySm)
          .disabled(model.shot === 0)
          .on('click', () => PluginPanelMessage.ChoseShot({ step: -1 }))
          .children('‹'),
        h.p
          .attr('id', 'plugin-shot-caption')
          .attr('aria-live', 'polite')
          .class(settingsNote)
          .children(shown === undefined ? '' : `${shown.caption} · ${model.shot + 1} of ${shots.length}`),
        h.button
          .attr('type', 'button')
          .attr('id', 'plugin-shot-next')
          .attr('aria-label', 'Next screenshot')
          .class(buttonClasses.secondarySm)
          .disabled(model.shot >= shots.length - 1)
          .on('click', () => PluginPanelMessage.ChoseShot({ step: 1 }))
          .children('›'),
      ),
    )
})

const overviewView = PluginPanelDef.fragment((h, _model: PluginPanelModel, detail: PluginDetail, anatomy: PluginAnatomy) => {
  const facts: ReadonlyArray<readonly [string, string]> = [
    ['Status', statusWords[detail.status]],
    ['Version', detail.version ?? '—'],
    ['Source', detail.source],
    ['Operations', String(anatomy.operations.length)],
    ['UI', String(anatomy.ui.length)],
  ]
  return h.div
    .class(styles.body)
    .children(
      detail.description === '' ? null : h.p.class(settingsNote).children(detail.description),
      h.dl.class(styles.facts).children(...facts.flatMap(([term, value]) => [h.dt.children(term), h.dd.children(value)])),
      ...detail.missing.map(requirement => PanelParts.error(h, { message: `Needs ${requirement.id}`, recovery: requirement.fix })),
      ...detail.diagnostics.map(line => h.p.class(panelClasses.error).children(line)),
      detail.gallery.length > 0 ? carouselView(h, _model, detail) : anatomyView(h, _model, anatomy),
    )
})

/** Settings' own rows for the plugin (golden rule 15: one settings renderer), applied as they change. */
const settingsView = PluginPanelDef.fragment((h, _model: PluginPanelModel, detail: PluginDetail) =>
  h.div.class(styles.body).children(pluginSettings(h, { plugin: detail.id, key: `plugin-panel-settings:${detail.id}` })),
)

/** Where a slot sits on screen, in a person's words; a slot nobody named here reads as its own words. */
const slotWords = {
  'statusbar.items': 'Status bar',
  'thread.header.actions': 'Thread header',
  'thread.header.lead': 'Thread header, start',
  'thread.row.badges': 'Thread list rows',
  'thread.composer.attachments': 'Composer attachments',
  'settings.sections': 'Settings',
  'sidebar.sections': 'Sidebar',
  'palette.actions': 'Command palette',
  'shell.rail-foot': 'Rail foot',
  'shell.notices': 'Notices',
  'shell.overlays': 'Overlays',
} satisfies Record<string, string>

const kindWords = {
  panel: 'Panel',
  settings: 'Settings page',
  'tool-view': 'Tool call view',
  'composer-command': 'Composer command',
  mention: 'Mention source',
  'palette-scope': 'Palette scope',
  'page-command': 'Page command',
  'setting-control': 'Setting control',
  'row-kind': 'Row kind',
  theme: 'Theme',
} satisfies Record<string, string>

const wordsOf = (id: string) => {
  const words = id.replaceAll(/[.:_-]+/gu, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** One table's words for `key`, when it has some. */
const wordIn = (table: Readonly<Record<string, string>>, key: string): string | undefined => table[key]

const whereOf = (reach: PluginUiReach) =>
  reach.slot === null ? (wordIn(kindWords, reach.kind) ?? wordsOf(reach.kind)) : (wordIn(slotWords, reach.slot) ?? wordsOf(reach.slot))

/** What a person can do with a UI item from here: see where it lives, or open it. */
const reachAction = (reach: PluginUiReach) => (reach.kind === 'slot' ? 'Show' : reach.kind === 'panel' || reach.kind === 'settings' ? 'Open' : undefined)

/** What is on screen first (slot items, panels, Settings pages), then the rest, as VS Code's Feature Contributions orders its tables. */
const reachRank = (reach: PluginUiReach) => ['slot', 'panel', 'settings'].indexOf(reach.kind) + 1 || 4

/** A hook's phase as what it does to the other plugin's operation (Express's and Koa's middleware words). */
const phaseWords = {
  admit: 'Checks before',
  prepare: 'Prepares the input of',
  around: 'Wraps',
  impl: 'Implements',
  finalize: 'Adjusts the result of',
  observe: 'Watches',
} satisfies Record<string, string>

const sectionHead = (h: Html.H<PluginPanelMessage>, title: string, count: number) =>
  h.h2.class(styles.sectionTitle).children(title, h.span.class(styles.count).children(String(count)))

/**
 * What the plugin adds, by what a person meets first (owner round 33 items 16/17; VS Code's Feature Contributions,
 * Chrome's extension details): its UI on screen, each shown where it lives or opened; the plugins that use it, one click
 * away; its operations folded by area; its hooks on other plugins' operations in words; its commands and screens.
 */
const contributionsView = PluginPanelDef.fragment((h, model: PluginPanelModel, anatomy: PluginAnatomy) => {
  const ui = anatomy.ui.toSorted((a, b) => reachRank(a) - reachRank(b))
  const usedBy = [
    ...anatomy.dependents.turnsOff.map(id => ({ id, why: 'Turned off with it' })),
    ...anatomy.dependents.degrades.map(id => ({ id, why: 'Loses a feature without it' })),
  ]
  const areas = [...new Set(anatomy.operations.map(id => id.split('.')[0] ?? id))]
  // Known phases in the order a call meets them; a phase this page has no words for still shows, under its own name.
  const phaseOrder = [...new Set([...Object.keys(phaseWords), ...anatomy.contributions.map(each => each.phase)])]
  const phases = phaseOrder.flatMap(phase => {
    const operations = anatomy.contributions.filter(each => each.phase === phase).map(each => each.operation)
    return operations.length === 0 ? [] : [{ phase, operations }]
  })
  return h.div.class(styles.body).children(
    ui.length === 0
      ? null
      : h.section
          .attr('data-plugin-section', 'ui')
          .class(styles.section)
          .children(
            sectionHead(h, 'On screen', ui.length),
            h.ul.class(styles.reaches).children(
              ...ui.map(reach => {
                const key = `${reach.kind}:${reach.id}`
                const label = reachAction(reach)
                return h.li
                  .key(key)
                  .class(styles.reach)
                  .attr('data-reach', key)
                  .children(
                    h.span.class(styles.reachTitle).children(reach.title),
                    h.span.class(styles.muted).children(whereOf(reach)),
                    label === undefined
                      ? h.span
                      : h.button
                          .attr('type', 'button')
                          .attr('data-reach-show', key)
                          .attr('aria-label', `${label} ${reach.title} (${whereOf(reach)})`)
                          .class(buttonClasses.ghostXs)
                          .on('click', () => PluginPanelMessage.PressedReach({ reach }))
                          .children(label),
                  )
              }),
            ),
          ),
    usedBy.length === 0
      ? null
      : h.section
          .attr('data-plugin-section', 'used-by')
          .class(styles.section)
          .children(
            sectionHead(h, 'Used by', usedBy.length),
            h.ul.class(styles.reaches).children(
              ...usedBy.map(each =>
                h.li
                  .key(each.id)
                  .class(styles.reach)
                  .children(
                    h.button
                      .attr('type', 'button')
                      .attr('data-used-by', each.id)
                      .class(`${buttonClasses.ghostXs} ${styles.reachTitle}`)
                      .on('click', () => PluginPanelMessage.OpenedPlugin({ id: each.id }))
                      .children(each.id),
                    h.span.class(styles.muted).children(each.why),
                  ),
              ),
            ),
          ),
    areas.length === 0
      ? null
      : h.section
          .attr('data-plugin-section', 'operations')
          .class(styles.section)
          .children(
            sectionHead(h, 'Operations', anatomy.operations.length),
            ...areas.map(area => {
              const operations = anatomy.operations.filter(id => (id.split('.')[0] ?? id) === area)
              const group = `operations:${area}`
              const open = areas.length === 1 || model.opened.includes(group)
              return h.div
                .key(group)
                .class(styles.group)
                .children(
                  h.button
                    .attr('type', 'button')
                    .attr('data-operation-area', area)
                    .attr('aria-expanded', String(open))
                    .class(`${buttonClasses.ghostXs} ${styles.area}`)
                    .on('click', () => PluginPanelMessage.ToggledGroup({ group }))
                    .children(
                      h.span.class(styles.chevron).attr('aria-hidden', 'true'),
                      h.span.class(styles.mono).children(area),
                      h.span.class(styles.count).children(String(operations.length)),
                    ),
                  open ? h.ul.class(`${styles.rows} ${styles.mono} ${styles.indent}`).children(...operations.map(id => h.li.key(id).children(id))) : null,
                )
            }),
          ),
    phases.length === 0
      ? null
      : h.section
          .attr('data-plugin-section', 'contributions')
          .class(styles.section)
          .children(
            sectionHead(h, "Hooks on other plugins' operations", anatomy.contributions.length),
            ...phases.map(each =>
              h.div
                .key(each.phase)
                .attr('data-hook-phase', each.phase)
                .class(styles.group)
                .children(
                  h.p
                    .class(styles.groupTitle)
                    .attr('data-tip', each.phase)
                    .children(wordIn(phaseWords, each.phase) ?? wordsOf(each.phase)),
                  h.ul.class(`${styles.rows} ${styles.mono}`).children(...each.operations.map(id => h.li.key(id).children(id))),
                ),
            ),
          ),
    listSection(h, model, { id: 'cli', title: 'Commands', rows: anatomy.cli.map(each => `mao ${each.command} — ${each.summary}`) }),
    listSection(h, model, { id: 'tui', title: 'Terminal screens', rows: anatomy.tui.map(each => each.title) }),
  )
})

const dependenciesView = PluginPanelDef.fragment((h, model: PluginPanelModel, anatomy: PluginAnatomy) =>
  h.div.class(styles.body).children(
    listSection(h, model, {
      id: 'requires',
      title: 'Needs',
      rows: anatomy.requires.map(
        each => `${each.id}${each.range === null ? '' : ` ${each.range}`} · ${each.on ? 'on' : 'off'}${each.found === null ? '' : ` · ${each.found}`}`,
      ),
    }),
    listSection(h, model, { id: 'turns-off', title: 'Turned off with it', rows: anatomy.dependents.turnsOff }),
    listSection(h, model, { id: 'degrades', title: 'Loses a feature without it', rows: anatomy.dependents.degrades }),
  ),
)

const permissionsView = PluginPanelDef.fragment((h, model: PluginPanelModel, detail: PluginDetail) =>
  h.div
    .class(styles.body)
    .children(
      listSection(h, model, { id: 'permissions', title: 'May use', rows: detail.permissions }),
      listSection(h, model, { id: 'calls', title: 'Operations it may call', rows: detail.calls, mono: true }),
      h.p.class(settingsNote).children(`Runs ${detail.placement}${detail.kind === 'builtin' ? ', in-process with maocode' : ''}.`),
    ),
)

/** Its changelog (JetBrains' What's New) and, for a plugin file, the versions it served with a revert each. */
const versionsView = PluginPanelDef.fragment((h, model: PluginPanelModel, detail: PluginDetail) => {
  const versions = versionsOf(model, detail)
  return h.div.class(styles.body).children(
    model.notes.length === 0
      ? null
      : h.section
          .attr('data-plugin-section', 'changelog')
          .class(styles.section)
          .children(
            h.h2.class(styles.sectionTitle).children('Changelog'),
            h.ul.class(styles.rows).children(
              ...model.notes.map(note =>
                h.li
                  .key(note.version)
                  .attr('data-note', note.version)
                  .attr('data-unread', String(model.unread.includes(note.version)))
                  .children(
                    h.strong.children(`${note.version}${model.unread.includes(note.version) ? ' · new' : ''}`),
                    h.span.class(styles.muted).children(` ${note.date}`),
                    h.ul.class(styles.rows).children(...note.lines.map(line => h.li.key(line).children(line))),
                  ),
              ),
            ),
          ),
    versions.length === 0
      ? null
      : h.section
          .attr('data-plugin-section', 'file-versions')
          .class(styles.section)
          .children(
            h.h2.class(styles.sectionTitle).children('File versions'),
            h.ul.class(styles.rows).children(
              ...versions.map(entry =>
                h.li
                  .key(String(entry.id))
                  .attr('data-version', String(entry.id))
                  .attr('data-version-status', entry.status)
                  .class(styles.cardHead)
                  .children(
                    h.span.children(
                      `#${entry.id} · ${PluginVersions.whenText(entry.at)} · ${PluginVersions.versionWords[entry.status]}${entry.reason === undefined ? '' : ` — ${entry.reason}`}`,
                    ),
                    entry.status === 'active'
                      ? null
                      : h.button
                          .attr('type', 'button')
                          .attr('data-version-revert', String(entry.id))
                          .class(buttonClasses.secondarySm)
                          .on('click', () => PluginPanelMessage.ClickedRevert({ to: entry.id }))
                          .children('Revert'),
                  ),
              ),
            ),
          ),
  )
})

const tabView = PluginPanelDef.fragment((h, model: PluginPanelModel, detail: PluginDetail, anatomy: PluginAnatomy) => {
  switch (model.tab) {
    case 'overview':
      return overviewView(h, model, detail, anatomy)
    case 'settings':
      return settingsView(h, model, detail)
    case 'contributions':
      return contributionsView(h, model, anatomy)
    case 'dependencies':
      return dependenciesView(h, model, anatomy)
    case 'permissions':
      return permissionsView(h, model, detail)
    case 'versions':
      return versionsView(h, model, detail)
  }
})

export const PluginPanelNoDeps = PluginPanelDef.make({
  init: $ =>
    $.set({
      tab: 'overview',
      detail: null,
      anatomy: null,
      error: '',
      diagram: false,
      opened: [],
      surface: 'desktop',
      shot: 0,
      shots: {},
      notes: [],
      unread: [],
      entries: [],
    }).run(LoadPlugin.make()),
  update: {
    Loaded: ($, { detail, anatomy }) => {
      const tab = tabsOf(detail, anatomy, $.model).includes($.model.tab) ? $.model.tab : 'overview'
      const surface = firstSurface(detail)
      const first = shotsOf(detail, surface)[0]
      const next = $.evolve({ detail, anatomy, tab, error: '', surface, shot: 0 }).emit(IslandEvents.TitleChanged({ title: detail.name }))
      const versions = LoadVersions.make({ id: detail.id, hot: detail.kind === 'hot' })
      return first === undefined || $.model.shots[first.file] !== undefined
        ? next.run(versions)
        : next.run(LoadShot.make({ id: detail.id, file: first.file }), versions)
    },
    Failed: ($, { message }) => $.evolve({ error: message }),
    Retried: $ => $.evolve({ error: '' }).run(LoadPlugin.make()),
    ChoseTab: ($, { tab }) => $.evolve({ tab }),
    ToggledDiagram: $ => $.evolve({ diagram: !$.model.diagram }),
    VersionsLoaded: ($, { notes, unread, entries }) => $.evolve({ notes, unread, entries }),
    ClickedRevert: ($, { to }) => ($.model.detail === null ? $ : $.run(AskRevertVersion.make({ id: $.model.detail.id, to }))),
    ConfirmedRevert: ($, { to }) => $.evolve({ error: '' }).run(RevertVersion.make({ to })),
    DeclinedRevert: $ => $,
    ShotLoaded: ($, { file, src }) => $.evolve({ shots: { ...$.model.shots, [file]: src } }),
    ChoseShot: ($, { step }) => {
      const detail = $.model.detail
      if (detail === null) return $
      const shots = shotsOf(detail, $.model.surface)
      const shot = Math.min(Math.max($.model.shot + step, 0), shots.length - 1)
      const file = shots[shot]?.file
      const next = $.evolve({ shot })
      return file === undefined || $.model.shots[file] !== undefined ? next : next.run(LoadShot.make({ id: detail.id, file }))
    },
    ChoseSurface: ($, { surface }) => {
      const detail = $.model.detail
      if (detail === null) return $
      const file = shotsOf(detail, surface)[0]?.file
      const next = $.evolve({ surface, shot: 0 })
      return file === undefined || $.model.shots[file] !== undefined ? next : next.run(LoadShot.make({ id: detail.id, file }))
    },
    ToggledGroup: ($, { group }) =>
      $.evolve({ opened: $.model.opened.includes(group) ? $.model.opened.filter(each => each !== group) : [...$.model.opened, group] }),
    PressedReach: ($, { reach }) => {
      if (reach.kind === 'slot' && reach.slot !== null)
        return $.emit(IslandEvents.RunCommand({ command: 'ui.locate', input: { slot: reach.slot, item: reach.id } }))
      if (reach.kind === 'panel') return $.emit(IslandEvents.OpenPanel({ kind: reach.id, params: {} }))
      if (reach.kind === 'settings') return $.emit(IslandEvents.RunCommand({ command: 'settings.section', input: { section: `plugin:${reach.id}` } }))
      return $
    },
    OpenedPlugin: ($, { id }) => $.emit(IslandEvents.OpenPanel({ kind: 'plugin', params: { plugin: id } })),
  },
  view: (h, model) => {
    const detail = model.detail
    const anatomy = model.anatomy
    return h.section
      .attr('id', 'plugin-panel')
      .attr('data-panel-page', '')
      .attr('data-plugin', detail?.id ?? '')
      .attr('data-tab', model.tab)
      .class(panelClasses.pageLane)
      .children(
        detail === null || anatomy === null
          ? model.error === ''
            ? PanelParts.loading(h, { label: 'Reading the plugin' })
            : PanelParts.error(h, { message: model.error, id: 'plugin-panel-error', action: { label: 'Retry', onPress: PluginPanelMessage.Retried() } })
          : h.div.class(styles.body).children(
              PanelParts.header(h, {
                title: detail.name,
                subtitle: [
                  detail.version ?? '',
                  anatomy.area === null ? '' : settingsCategoryTitles[anatomy.area],
                  statusWords[detail.status],
                  detail.kind === 'builtin' ? '' : detail.kind,
                ]
                  .filter(part => part !== '')
                  .join(' · '),
              }),
              h.div.class(styles.tabs).children(
                PanelParts.segmented(h, {
                  label: `${detail.name} details`,
                  value: model.tab,
                  options: tabsOf(detail, anatomy, model).map(tab => ({ value: tab, label: tabTitles[tab] })),
                  onPick: value => PluginPanelMessage.ChoseTab({ tab: PluginTab.literals.find(tab => tab === value) ?? 'overview' }),
                  marker: 'data-plugin-tab',
                }),
              ),
              model.error === '' ? null : PanelParts.error(h, { message: model.error, id: 'plugin-panel-error' }),
              tabView(h, model, detail, anatomy),
            ),
      )
  },
})

/** What the panel tells the shell: its tab's title, and the Settings section to open. */
export const PluginPanelEvents = IslandEvents

/**
 * Built per panel (`local`): `LoadPlugin` reads the panel's `IslandParams`, and a provide shared per Env built it once, so
 * a second plugin panel loaded the first one's plugin.
 */
export const PluginPanel = PluginPanelNoDeps.pipe(
  Component.provide([LoadPlugin.layer, LoadShot.layer, LoadVersions.layer, RevertVersion.layer, AskRevertVersion.layer.pipe(Layer.provide(PageDialog.layer))], {
    local: true,
  }),
)

export default { component: PluginPanel, events: PluginPanelEvents } satisfies IslandModule
