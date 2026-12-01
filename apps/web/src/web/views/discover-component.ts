import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { DiscoverEntry, decodeProjection } from '@maocode/discover-ui/catalog'
import { CatalogView } from '@maocode/discover-ui/view'
import {
  ChangeResult,
  OnboardingStepStatus,
  PluginSummary,
  onboardingStatus,
  pluginsDisable,
  pluginsEnable,
  pluginsList,
} from '@maocode/plugin-manager/contracts'
import { Effect, Option, Schema, Stream } from 'effect'
import { settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { IslandEvents } from '../effect-ui/island.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { PageUrl } from '../url-state.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { DiscoverRows, type DiscoverRow } from './discover-panel.ts'
import { render } from './discover-render.ts'

/**
 * Discover, in the app: what this installation loads, what the catalog says about each plugin, the setup steps it still
 * wants, and the one switch that changes it. Three reads — `plugins.list`, `onboarding.status` and the shared catalog
 * projection the page serves (`catalog.json`, a docs build's output) — and one write per plugin, through the plugin
 * manager's own `plugins.enable`/`plugins.disable`, so the panel never holds a second mutation path
 * (`plans/work/discover.v2026-11-27.md` chunk F). The catalog prose, evidence and step list are the shared DOM-free trees
 * (`@maocode/discover-ui/view`), mapped onto Effect UI by `discover-render.ts`: the docs site, the setup app and this
 * panel show one catalog.
 */

/** What the panel tells the shell: nothing. It changes the installation through operations, never through the page. */
/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const events = IslandEvents

export const DiscoverMessage = UiSchema.TaggedEnum({
  LoadedPlugins: { plugins: Schema.Array(PluginSummary) },
  LoadedSteps: { steps: Schema.Array(OnboardingStepStatus) },
  /** `onboarding.status` refused: the steps' own failure, which leaves the plugin list standing. */
  StepsFailed: { message: Schema.String },
  /** The page's `catalog.json`, as it read it: decoded here, once, at this boundary. */
  CatalogAnswered: { json: Schema.String },
  /** The page serves no catalog: why, and the one thing to do about it. */
  CatalogUnreachable: { hint: Schema.String },
  Selected: { id: Schema.String },
  /** The address bar moved (Back or Forward): show the plugin's page it names now, or the list when it names none. */
  OpenedByUrl: { id: Schema.String },
  /** The write to run: the row's own switch, off to on or on to off. */
  Toggle: { id: Schema.String, enable: Schema.Boolean },
  Toggled: { id: Schema.String, result: ChangeResult },
  FailedWrite: { message: Schema.String },
  Failed: { message: Schema.String },
})
export type DiscoverMessage = typeof DiscoverMessage.Type

/** The read that fills the list: the installation's own plugins, never a catalog guess. */
export class LoadPlugins extends Command.Service<LoadPlugins>()('discover/LoadPlugins', { args: {}, success: DiscoverMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(pluginsList, {}).pipe(
          Effect.match({
            onSuccess: plugins => DiscoverMessage.LoadedPlugins({ plugins }),
            onFailure: error => DiscoverMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The setup steps of every plugin, read once: `onboarding.status` already answers them for the whole installation. */
export class LoadSteps extends Command.Service<LoadSteps>()('discover/LoadSteps', { args: {}, success: DiscoverMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(onboardingStatus, {}).pipe(
          Effect.match({
            onSuccess: report => DiscoverMessage.LoadedSteps({ steps: report.steps }),
            onFailure: error => DiscoverMessage.StepsFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Where the shared catalog sits: beside the page that draws it, whatever path the app was served from. */
const catalogUrl = () => new URL('catalog.json', globalThis.location.href)

/**
 * The catalog the page serves, read once. A page that serves none — a dev session, a build without the docs output —
 * answers with the recovery the panel shows: the catalog is a docs build's output, never something the app invents.
 */
export class LoadCatalog extends Command.Service<LoadCatalog>()('discover/LoadCatalog', { args: {}, success: DiscoverMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.succeed(() =>
      Effect.promise(async (): Promise<DiscoverMessage> => {
        const url = catalogUrl()
        const serve = `Serve ${url.pathname} beside the app: \`node --run docs:build\` writes it.`
        try {
          const response = await fetch(url)
          if (!response.ok) return DiscoverMessage.CatalogUnreachable({ hint: `${url.pathname} answered ${response.status}. ${serve}` })
          const body = await response.text()
          // A dev server answers an unknown path with the app itself: anything but an object is not the catalog.
          if (!body.trimStart().startsWith('{'))
            return DiscoverMessage.CatalogUnreachable({
              hint: `${url.pathname} answered ${response.status}, not the catalog (a page that serves one answers JSON). ${serve}`,
            })
          return DiscoverMessage.CatalogAnswered({ json: body })
        } catch (cause) {
          return DiscoverMessage.CatalogUnreachable({ hint: `${url.pathname} could not be read (${String(cause)}). ${serve}` })
        }
      }),
    ),
  )
}

/** The one switch: the operation owns the requirements, the grants and the reload, and its refusal is shown as it is. */
export class Toggle extends Command.Service<Toggle>()('discover/Toggle', {
  args: { id: Schema.String, enable: Schema.Boolean },
  success: DiscoverMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, enable }: { readonly id: string; readonly enable: boolean }) =>
        (enable ? client.invoke(pluginsEnable, { id }) : client.invoke(pluginsDisable, { id })).pipe(
          Effect.match({
            onSuccess: result => DiscoverMessage.Toggled({ id, result }),
            onFailure: error => DiscoverMessage.FailedWrite({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const CatalogNote = Schema.Struct({ message: Schema.String, hint: Schema.String })

const DiscoverModel = Schema.Struct({
  plugins: Schema.Array(PluginSummary),
  steps: Schema.Array(OnboardingStepStatus),
  /** The plugin whose page the reader opened; `null` shows the list alone. */
  selected: Schema.NullOr(Schema.String),
  /** The catalog page this page carries: `null` when it carries none. */
  entries: Schema.NullOr(Schema.Array(DiscoverEntry)),
  /** Why no catalog, as one line and one thing to do. */
  catalogNote: Schema.NullOr(CatalogNote),
  /** False until the page's own catalog answered, so the panel never claims "none" while it is still reading. */
  catalogRead: Schema.Boolean,
  /** False until `plugins.list` answered. */
  loaded: Schema.Boolean,
  /** False until `onboarding.status` answered, so a plugin's page says it is reading instead of claiming no step. */
  stepsLoaded: Schema.Boolean,
  /** Why `onboarding.status` refused, in its own words: the steps' failure, never the whole panel's. */
  stepsError: Schema.String,
  /** What the last write did, in the operation's own words. */
  notice: Schema.NullOr(Schema.Struct({ tone: Schema.Literals(['info', 'error']), message: Schema.String })),
  error: Schema.String,
})

type Model = typeof DiscoverModel.Type

/** What the body the page serves decodes to; a mismatch is a note, never a half-drawn catalog. */
const catalogOf = (json: string): Pick<Model, 'entries' | 'catalogNote'> => {
  const parsed = Option.getOrNull(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(json))
  if (parsed === null)
    return { entries: null, catalogNote: { message: 'the catalog this page carries is not JSON', hint: 'Rebuild it with `node --run docs:build`.' } }
  const decoded = decodeProjection(parsed)
  if ('refusal' in decoded) return { entries: null, catalogNote: decoded.refusal }
  return { entries: decoded.projection.entries, catalogNote: null }
}

/** The write's own answer: the files it wrote and the generation it produced. */
const wroteText = (result: Schema.Schema.Type<typeof ChangeResult>): string =>
  `${result.id}: ${result.files.length === 0 ? 'no file written' : result.files.map(file => file.file).join(', ')} · generation ${result.generation.generation}`

const styles = {
  list: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap', minWidth: 0 }),
  // A phone is 390 px wide: a long plugin name wraps inside the row instead of pushing the row past the panel.
  rowButton: css.class({ maxWidth: '100%', minWidth: 0, height: 'auto', whiteSpace: 'normal', textAlign: 'start', overflowWrap: 'anywhere' }),
  state: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  detail: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  actions: css.class({ display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap' }),
}

/** One row: the plugin's name, the state it is in, and the way to its page. */
const rowView = (h: Html.H<DiscoverMessage>, row: DiscoverRow, selected: boolean) =>
  h.li
    .key(row.id)
    .class(styles.row)
    .attr('data-plugin', row.id)
    .children(
      Button(h, { props: { type: 'button' }, onPress: DiscoverMessage.Selected({ id: row.id }) })
        .attr('id', `discover-open-${row.id}`)
        .attr('aria-current', selected ? 'true' : 'false')
        .class(buttonClasses.secondarySm, styles.rowButton)
        .children(row.title),
      h.span.class(styles.state).attr('data-state', row.state).children(DiscoverRows.label(row)),
    )

/** The catalog's sections for one plugin, as the shared detail tree draws them: prose, evidence, what it needs. */
const entryView = (h: Html.H<DiscoverMessage>, entry: DiscoverEntry) =>
  // The panel draws this page above its list, on the same document: the shared page's back link points at it.
  render(h, CatalogView.detail(entry, { backHref: '#discover-plugins' }))

/** What the steps read has to say so far: still out, its own refusal, or the answer the plugin's steps come from. */
interface StepsState {
  readonly loaded: boolean
  readonly error: string
}

/**
 * The steps' answer, told apart from the two reads around it: still being read, the read's own refusal, or what it
 * answered (this plugin's steps, or none left). A refusal is the steps read's, not a failure of the whole panel.
 */
const stepsView = (h: Html.H<DiscoverMessage>, steps: ReadonlyArray<OnboardingStepStatus>, state: StepsState) => {
  if (state.error !== '') return h.p.attrs({ id: 'discover-steps', role: 'alert' }).class(settingsNote).children(state.error)
  if (state.loaded === false) return h.p.attrs({ id: 'discover-steps', role: 'status' }).class(settingsNote).children('Reading setup steps…')
  if (steps.length === 0) return h.p.attr('id', 'discover-steps').class(settingsNote).children('no setup step left for this plugin')
  return h.div.attr('id', 'discover-steps').children(render(h, CatalogView.guidedSteps(DiscoverRows.guidedSteps(steps))))
}

/** The plugin's page: its switch, what its requirements are missing, the catalog's sections and its setup steps. */
const detailView = (h: Html.H<DiscoverMessage>, row: DiscoverRow, steps: ReadonlyArray<OnboardingStepStatus>, stepsState: StepsState) =>
  h.section
    .attr('id', 'discover-detail')
    .attr('data-view', 'detail')
    .class(styles.detail)
    .children(
      h.div.class(styles.actions).children(
        row.summary === undefined
          ? h.p
              .attr('id', 'discover-uninstalled')
              .attr('data-plugin', row.id)
              .attr('data-state', row.state)
              .class(settingsNote)
              .children('not in this installation')
          : Button(h, { props: { type: 'button' }, onPress: DiscoverMessage.Toggle({ id: row.id, enable: row.state !== 'enabled' }) })
              .attr('id', 'discover-toggle')
              .attr('data-plugin', row.id)
              .attr('data-state', row.state)
              .class(buttonClasses.secondarySm)
              .children(row.state === 'enabled' ? 'Disable' : 'Enable'),
        row.summary !== undefined && row.summary.missing.length > 0
          ? h.ul
              .attr('id', 'discover-missing')
              .class(styles.list)
              .children(...row.summary.missing.map(requirement => h.li.children(`${requirement.id}: ${requirement.wanted ?? 'missing'} — ${requirement.fix}`)))
          : [],
      ),
      // A plugin the catalog has no page for still says what the installation knows: its own words, its version, its source.
      row.entry !== undefined || row.summary === undefined
        ? []
        : h.section
            .attr('id', 'discover-facts')
            .attr('aria-label', `what this installation says about ${row.id}`)
            .class(styles.detail)
            .children(
              h.p.class(settingsNote).children(row.summary.description),
              h.p
                .class(settingsNote)
                .children(
                  `${row.summary.version === null ? 'no version recorded' : `version ${row.summary.version}`} · ${row.summary.kind} · ${row.summary.source}`,
                ),
            ),
      row.entry === undefined ? [] : entryView(h, row.entry),
      stepsView(h, steps, stepsState),
    )

const DiscoverDef = Html.component({ name: 'Discover', model: DiscoverModel, message: DiscoverMessage, events })

export const DiscoverNoDeps = DiscoverDef.make({
  init: $ =>
    $.set({
      plugins: [],
      steps: [],
      selected: PageUrl.read().discover === '' ? null : PageUrl.read().discover,
      entries: null,
      catalogNote: null,
      catalogRead: false,
      loaded: false,
      stepsLoaded: false,
      stepsError: '',
      notice: null,
      error: '',
    }).run(LoadPlugins.make(), LoadSteps.make(), LoadCatalog.make()),
  update: {
    LoadedPlugins: ($, { plugins }) => $.evolve({ plugins, loaded: true, error: '' }),
    LoadedSteps: ($, { steps }) => $.evolve({ steps, stepsLoaded: true, stepsError: '' }),
    StepsFailed: ($, { message }) => $.evolve({ stepsLoaded: true, stepsError: message }),
    CatalogAnswered: ($, { json }) => $.evolve({ ...catalogOf(json), catalogRead: true }),
    CatalogUnreachable: ($, { hint }) => $.evolve({ entries: null, catalogNote: { message: 'no catalog in this build', hint }, catalogRead: true }),
    Selected: ($, { id }) => {
      PageUrl.write({ discover: id === '' ? null : id }, 'push')
      return $.evolve({ selected: id, notice: null })
    },
    OpenedByUrl: ($, { id }) => $.evolve({ selected: id === '' ? null : id, notice: null }),
    Toggle: ($, { id, enable }) => $.run(Toggle.make({ id, enable })),
    Toggled: ($, { result }) => $.evolve({ notice: { tone: 'info', message: wroteText(result) } }).run(LoadPlugins.make()),
    FailedWrite: ($, { message }) => $.evolve({ notice: { tone: 'error', message } }),
    Failed: ($, { message }) => $.evolve({ loaded: true, error: message }),
  },
  subscriptions: () => [
    // The open plugin's page is a place a link can name, so Back and Forward are that choice again.
    Subscription.make('discoverUrl', PageUrl.changes.pipe(Stream.map(() => DiscoverMessage.OpenedByUrl({ id: PageUrl.read().discover })))),
  ],
  view: (h, model) => {
    const listed = DiscoverRows.of({ entries: model.entries ?? [], plugins: model.plugins, cataloged: model.entries !== null })
    const selected = model.selected === null ? undefined : listed.find(row => row.id === model.selected)
    return h.section
      .attr('id', 'discover')
      .class(settingsPanel)
      .children(
        h.h2.children('Discover'),
        model.catalogRead ? [] : h.p.attr('id', 'discover-catalog-loading').class(settingsNote).attr('role', 'status').children('Reading the catalog…'),
        model.catalogNote === null ? [] : render(h, CatalogView.notice({ tone: 'info', message: model.catalogNote.message, hint: model.catalogNote.hint })),
        model.loaded ? [] : h.p.attr('id', 'discover-loading').class(settingsNote).attr('role', 'status').children('Reading the plugins…'),
        selected === undefined
          ? h.p.attr('id', 'discover-empty').class(settingsNote).children('Choose a plugin to see its catalog page and setup steps.')
          : detailView(h, selected, DiscoverRows.stepsOf(model.steps, selected.id), { loaded: model.stepsLoaded, error: model.stepsError }),
        h.ul
          .attr('id', 'discover-plugins')
          .class(styles.list)
          .children(...listed.map(row => rowView(h, row, row.id === model.selected))),
        model.notice === null
          ? []
          : h.div.attr('id', 'discover-notice').children(render(h, CatalogView.notice({ tone: model.notice.tone, message: model.notice.message }))),
        model.error === '' ? [] : h.p.attrs({ id: 'discover-error', role: 'alert' }).class(settingsNote).children(model.error),
      )
  },
})

/** Discover: its Commands read and write through the page's connection, provided by the island. */
/** The catalog on Effect UI: its Commands read and toggle through the page's connection. */
export const component = DiscoverNoDeps.pipe(Component.provide([LoadPlugins.layer, LoadSteps.layer, LoadCatalog.layer, Toggle.layer]))
