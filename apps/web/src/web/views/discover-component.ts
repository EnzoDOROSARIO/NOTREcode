import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { CatalogView } from '@maocode/discover-ui/view'
import {
  ChangeResult,
  MarketEntry,
  MarketIndexStatus,
  OnboardingStepStatus,
  PluginAnatomy,
  PluginImpact,
  onboardingStatus,
  pluginsAnatomy,
  pluginsAsset,
  pluginsCatalog,
  pluginsDisable,
  pluginsEnable,
  pluginsImpact,
  pluginsInstall,
} from '@maocode/plugin-manager/contracts'
import { matchesMarketQuery } from '@maocode/plugin-manager/market-match'
import { type PluginTag, pluginTagTitles } from '@maocode/runtime-contracts/plugin-tag'
import { panelClasses, PanelParts } from '@maocode/web-plugin/panel'
import { Effect, Schema, Stream } from 'effect'
import { srOnly } from '../design/common.ts'
import { css } from '../design/css.ts'
import { IslandEvents } from '../effect-ui/island.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { DiscoverStateFilter, PageUrl } from '../url-state.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { DiscoverSteps } from './discover-panel.ts'
import { render } from './discover-render.ts'

/**
 * Discover, the marketplace (owner round 28 item 5; docs/research/marketplace-2026-12-05.md): search first and the
 * categories under it (Raycast Store), a card per plugin with its pitch and a one-click switch (VS Code's Install on
 * the row), and a page per plugin with its screenshots, what it adds (VS Code's Feature Contributions, from
 * `plugins.anatomy`), its features, use cases and setup steps. Every read is an operation — `plugins.catalog`, which the
 * build carries, so the page never waits on a docs build — and every switch is the plugin manager's own
 * `plugins.enable`/`plugins.disable`; turning one off first says what goes with it (`plugins.impact`).
 */

/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const events = IslandEvents

/** How many screenshot pairs a plugin's page reads: the strip shows these, the rest stay on the docs page. */
const shownPairs = 4

export const DiscoverMessage = UiSchema.TaggedEnum({
  /** `catalog`: where the public catalog stands; absent when the answer carries none. */
  CatalogLoaded: { entries: Schema.Array(MarketEntry), catalog: Schema.optionalKey(MarketIndexStatus) },
  CatalogFailed: { message: Schema.String },
  Retried: {},
  /** Fetch the public catalog again now, instead of the copy cached for hours. */
  Refreshed: {},
  LoadedSteps: { steps: Schema.Array(OnboardingStepStatus) },
  /** `onboarding.status` refused: the steps' own failure, which leaves the catalog standing. */
  StepsFailed: { message: Schema.String },
  Searched: { query: Schema.String },
  TagPicked: { tag: Schema.String },
  StatePicked: { state: Schema.String },
  Selected: { id: Schema.String },
  /** Back to the list from a plugin's page. */
  Closed: {},
  /** The address bar moved (Back or Forward): the plugin page, search, category and state it names now. */
  OpenedByUrl: { id: Schema.String, query: Schema.String, tag: Schema.String, state: Schema.String },
  AnatomyLoaded: { id: Schema.String, anatomy: PluginAnatomy },
  ImpactLoaded: { id: Schema.String, impact: PluginImpact },
  /** A detail read refused: the page still stands, the section says why. */
  DetailFailed: { id: Schema.String, message: Schema.String },
  ShotLoaded: { file: Schema.String, src: Schema.String },
  ShotFailed: { file: Schema.String, message: Schema.String },
  /** The write to run: the switch on a card or a page, off to on or on to off. */
  Toggle: { id: Schema.String, enable: Schema.Boolean },
  Toggled: { id: Schema.String, result: ChangeResult },
  FailedWrite: { message: Schema.String },
  /** Install a plugin only the public catalog lists, from the source it names, with the permissions granted so far. */
  Install: { id: Schema.String, source: Schema.String, grant: Schema.Array(Schema.String) },
  /** The plugin asks for permissions: the person allows them, or cancels. */
  AskedGrant: { id: Schema.String, source: Schema.String, missing: Schema.Array(Schema.String) },
  GrantCancelled: {},
})
export type DiscoverMessage = typeof DiscoverMessage.Type

/** The marketplace read: every plugin with what the build's catalog says about it. */
export class LoadCatalog extends Command.Service<LoadCatalog>()('discover/LoadCatalog', {
  args: { refresh: Schema.Boolean },
  success: DiscoverMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ refresh }: { readonly refresh: boolean }) =>
        client.invoke(pluginsCatalog, refresh ? { refresh } : {}).pipe(
          Effect.match({
            onSuccess: catalog => DiscoverMessage.CatalogLoaded({ entries: catalog.entries, catalog: catalog.catalog }),
            onFailure: error => DiscoverMessage.CatalogFailed({ message: describeError(error) }),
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

/** What one plugin adds: its panels, commands, CLI and settings, generated from the live registry. */
export class LoadAnatomy extends Command.Service<LoadAnatomy>()('discover/LoadAnatomy', {
  args: { id: Schema.String },
  success: DiscoverMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(pluginsAnatomy, { id }).pipe(
          Effect.match({
            onSuccess: anatomy => DiscoverMessage.AnatomyLoaded({ id, anatomy }),
            onFailure: error => DiscoverMessage.DetailFailed({ id, message: describeError(error) }),
          }),
        )
    }),
  )
}

/** What turning one plugin off would take with it, read before the switch is offered. */
export class LoadImpact extends Command.Service<LoadImpact>()('discover/LoadImpact', {
  args: { id: Schema.String },
  success: DiscoverMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(pluginsImpact, { id }).pipe(
          Effect.match({
            onSuccess: impact => DiscoverMessage.ImpactLoaded({ id, impact }),
            onFailure: error => DiscoverMessage.DetailFailed({ id, message: describeError(error) }),
          }),
        )
    }),
  )
}

/** One screenshot, as `plugins.asset` serves it: only a file the catalog names. */
export class LoadShot extends Command.Service<LoadShot>()('discover/LoadShot', {
  args: { id: Schema.String, file: Schema.String },
  success: DiscoverMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, file }: { readonly id: string; readonly file: string }) =>
        client.invoke(pluginsAsset, { id, file }).pipe(
          Effect.match({
            onSuccess: asset => DiscoverMessage.ShotLoaded({ file, src: `data:${asset.mediaType};base64,${asset.base64}` }),
            onFailure: error => DiscoverMessage.ShotFailed({ file, message: describeError(error) }),
          }),
        )
    }),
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

/**
 * `plugins.install` from the source the index names. A plugin that asks for permissions answers with them, and the
 * person allows them before anything is installed (the Settings › Plugins install dialog does the same).
 */
export class InstallFromIndex extends Command.Service<InstallFromIndex>()('discover/InstallFromIndex', {
  args: { id: Schema.String, source: Schema.String, grant: Schema.Array(Schema.String) },
  success: DiscoverMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (args: { readonly id: string; readonly source: string; readonly grant: ReadonlyArray<string> }) =>
        client.invoke(pluginsInstall, args.grant.length === 0 ? { source: args.source } : { source: args.source, grant: args.grant }).pipe(
          Effect.map(result => DiscoverMessage.Toggled({ id: args.id, result: { id: result.id, files: result.files, generation: result.generation } })),
          Effect.catchTag('PluginPermissionsMissing', error =>
            Effect.succeed(DiscoverMessage.AskedGrant({ id: args.id, source: args.source, missing: [...args.grant, ...error.missing] })),
          ),
          Effect.catch(error => Effect.succeed(DiscoverMessage.FailedWrite({ message: describeError(error) }))),
        )
    }),
  )
}

const Shot = Schema.Struct({ src: Schema.NullOr(Schema.String), error: Schema.String })

const DiscoverModel = Schema.Struct({
  entries: Schema.Array(MarketEntry),
  /** False until `plugins.catalog` answered, so the page never claims "nothing matches" while it is still reading. */
  loaded: Schema.Boolean,
  error: Schema.String,
  steps: Schema.Array(OnboardingStepStatus),
  stepsLoaded: Schema.Boolean,
  stepsError: Schema.String,
  /** This panel's search and filters: two Discover panels keep their own. */
  query: Schema.String,
  tag: Schema.String,
  state: DiscoverStateFilter,
  /** Where the public catalog stands; `null` until the catalog answered. */
  index: Schema.NullOr(MarketIndexStatus),
  /** The permissions a plugin being installed asks for, waiting for the person to allow them. */
  grant: Schema.NullOr(Schema.Struct({ id: Schema.String, source: Schema.String, missing: Schema.Array(Schema.String) })),
  /** The plugin whose page is open; `null` shows the list. */
  selected: Schema.NullOr(Schema.String),
  anatomy: Schema.NullOr(PluginAnatomy),
  impact: Schema.NullOr(PluginImpact),
  detailError: Schema.String,
  shots: Schema.Record(Schema.String, Shot),
  /** The plugin a switch is in flight for: its button says so and does not take a second press. */
  pending: Schema.NullOr(Schema.String),
  /** What the last write did, in the operation's own words. */
  notice: Schema.NullOr(Schema.Struct({ tone: Schema.Literals(['info', 'error']), message: Schema.String })),
})
type DiscoverModel = typeof DiscoverModel.Type

/** The write's own answer: the files it wrote and the generation it produced. */
const wroteText = (result: Schema.Schema.Type<typeof ChangeResult>): string =>
  `${result.id}: ${result.files.length === 0 ? 'no file written' : result.files.map(file => file.file).join(', ')} · generation ${result.generation.generation}`

const isOn = (entry: MarketEntry) => entry.status === 'enabled'

const styles = {
  grid: css.class({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(300px, 100%), 1fr))',
    gap: 1.5,
    margin: 0,
    padding: 0,
    listStyle: 'none',
  }),
  card: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    minWidth: 0,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    transitionProperty: 'border-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'hover',
    _hover: { borderColor: 'border-strong' },
  }),
  cardHead: css.class({ display: 'flex', alignItems: 'center', gap: 1.25, minWidth: 0 }),
  glyph: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '32px',
    height: '32px',
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontSize: 'md',
    fontWeight: 'semibold',
    textTransform: 'uppercase',
  }),
  cardMain: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  open: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    minHeight: '28px',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    fontWeight: 'medium',
    textAlign: 'start',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _hover: { textDecoration: 'underline' },
    // The whole card opens the page: the title's hit area covers it, the switch sits above it.
    _after: { content: '""', position: 'absolute', inset: 0 },
    phone: { minHeight: '44px' },
  }),
  relative: css.class({ position: 'relative' }),
  pitch: css.class({
    margin: 0,
    color: 'fg-muted',
    fontSize: 'sm',
    lineHeight: 'snug',
    // Two lines of pitch, so every card in a row has the same height.
    maxHeight: '2.8em',
    overflow: 'hidden',
  }),
  meta: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, color: 'fg-subtle', fontSize: 'xs' }),
  cardSwitch: css.class({ position: 'relative', zIndex: 1, phone: { minHeight: '44px' } }),
  // One scrolling row on a phone (Linear's and Raycast's filter bars), wrapped rows on a desktop.
  tags: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 0.5,
    minWidth: 0,
    phone: { flexWrap: 'nowrap', overflowX: 'auto', scrollbarWidth: 'none', marginInline: -1.5, paddingInline: 1.5 },
  }),
  tag: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '26px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flex: 'none',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-pressed="true"]': { backgroundColor: 'accent-subtle', borderColor: 'accent', color: 'accent-ink' },
    phone: { minHeight: '44px' },
  }),
  tagCount: css.class({ color: 'fg-subtle', fontVariantNumeric: 'tabular-nums' }),
  detail: css.class({ display: 'flex', flexDirection: 'column', gap: 2.5, minWidth: 0 }),
  back: css.class({ alignSelf: 'flex-start' }),
  hero: css.class({
    display: 'grid',
    gridTemplateColumns: '48px minmax(0, 1fr) auto',
    alignItems: 'start',
    gap: 1.5,
    phone: { gridTemplateColumns: '48px minmax(0, 1fr)' },
  }),
  heroGlyph: css.class({ width: '48px', height: '48px', fontSize: 'xl' }),
  heroTitle: css.class({ margin: 0, fontSize: 'xl', fontWeight: 'semibold', color: 'fg', overflowWrap: 'anywhere' }),
  heroActions: css.class({ display: 'flex', alignItems: 'center', gap: 1, phone: { gridColumn: '1 / -1' } }),
  strip: css.class({
    display: 'flex',
    gap: 1.5,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    overflowX: 'auto',
    scrollSnapType: 'x proximity',
    paddingBottom: 0.5,
  }),
  shot: css.class({ flex: '0 0 min(560px, 88%)', scrollSnapAlign: 'start', display: 'flex', flexDirection: 'column', gap: 0.5 }),
  shotFrame: css.class({
    boxSizing: 'border-box',
    aspectRatio: '16 / 10',
    width: '100%',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
    objectFit: 'cover',
    objectPosition: 'top left',
  }),
  // A phone capture is tall: shown whole, narrower, instead of cropped to the desktop frame.
  // The same height as a desktop frame beside it (min(560px, 88%) wide at 16:10): 350 × 390 / 844 ≈ 162 px wide.
  shotPhone: css.class({ flexBasis: 'min(162px, 40%)', '& img, & div': { aspectRatio: '390 / 844', objectFit: 'contain' } }),
  shotNote: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 2, color: 'fg-subtle', fontSize: 'sm', textAlign: 'center' }),
  adds: css.class({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(220px, 100%), 1fr))',
    gap: 1,
    margin: 0,
    padding: 0,
    listStyle: 'none',
  }),
  addsItem: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  addsLabel: css.class({ color: 'fg-subtle', fontSize: 'xs', textTransform: 'uppercase' }),
  features: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1.5 }),
  feature: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  featureTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium', color: 'fg' }),
  impact: css.class({ margin: 0, color: 'warning-ink', fontSize: 'sm' }),
  indexNote: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, color: 'fg-muted', fontSize: 'sm' }),
  grant: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'warning',
    borderRadius: 'md',
    backgroundColor: 'warning-subtle',
  }),
  grantText: css.class({ margin: 0, color: 'fg', fontSize: 'sm', fontWeight: 'medium' }),
  grantActions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, '& > button': { phone: { minHeight: '44px' } } }),
}

/** The first letter of a plugin's name, in its tile: the catalog has no icons of its own yet. */
const glyphOf = (entry: MarketEntry) => (entry.name.trim()[0] ?? entry.id[0] ?? '?').toUpperCase()

const stateWord = (entry: MarketEntry): string => {
  switch (entry.status) {
    case 'enabled':
      return 'On'
    case 'failed':
      return 'Failed'
    case 'pending':
      return 'Loading'
    case 'settings-only':
    case 'disabled':
      return 'Off'
    case 'available':
      return 'Not installed'
  }
}

/** The switch on a card or a page: nothing for a core plugin, which cannot be turned off. */
const switchButton = (h: Html.H<DiscoverMessage>, entry: MarketEntry, options: { readonly pending: boolean; readonly page: boolean }) => {
  if (entry.core) return h.span.class(panelClasses.chip).attr('data-state', 'core').children('Core')
  if (entry.install !== null) {
    const label = options.pending ? 'Installing…' : 'Install'
    return h.button
      .attr('type', 'button')
      .attr('id', options.page ? 'discover-toggle' : undefined)
      .attr('data-install', entry.id)
      .attr('aria-label', `${label} ${entry.name}`)
      .attr('aria-disabled', options.pending ? 'true' : 'false')
      .class(`${buttonClasses.secondarySm} ${styles.cardSwitch}`)
      .on('click', DiscoverMessage.Install({ id: entry.id, source: entry.install, grant: [] }))
      .children(label)
  }
  const enable = !isOn(entry)
  const label = options.pending ? (enable ? 'Turning on…' : 'Turning off…') : enable ? 'Turn on' : 'Turn off'
  return h.button
    .attr('type', 'button')
    .attr('id', options.page ? 'discover-toggle' : undefined)
    .attr('data-toggle', entry.id)
    .attr('data-state', entry.status)
    .attr('aria-label', `${label} ${entry.name}`)
    .attr('aria-disabled', options.pending ? 'true' : 'false')
    .class(`${buttonClasses.secondarySm} ${styles.cardSwitch}`)
    .on('click', DiscoverMessage.Toggle({ id: entry.id, enable }))
    .children(label)
}

const signatureWords = { verified: 'Verified', unsigned: 'Unsigned', mismatch: 'Signature mismatch' } satisfies Record<
  NonNullable<MarketEntry['signature']>,
  string
>

/**
 * The public catalog's verdict on a release (marketplace-plan D12), like npm's provenance badge: shown, never blocking.
 * Nothing for a built-in or a plugin file, which ship with this installation.
 */
const signatureBadge = (h: Html.H<DiscoverMessage>, entry: MarketEntry) => {
  if (entry.signature === null) return null
  const tone = entry.signature === 'verified' ? panelClasses.chipSuccess : entry.signature === 'mismatch' ? panelClasses.chipWarning : panelClasses.chip
  return h.span
    .class(tone)
    .attr('data-signature', entry.signature)
    .attr('data-tip', entry.signer === null ? undefined : `Signed by ${entry.signer}`)
    .children(signatureWords[entry.signature])
}

const cardView = (h: Html.H<DiscoverMessage>, entry: MarketEntry, pending: boolean) =>
  h.li
    .key(entry.id)
    .class(`${styles.card} ${styles.relative}`)
    .attr('data-plugin', entry.id)
    .attr('data-state', entry.status)
    .children(
      h.div.class(styles.cardHead).children(
        h.span.attr('aria-hidden', 'true').class(styles.glyph).children(glyphOf(entry)),
        h.button
          .attr('type', 'button')
          .attr('id', `discover-open-${entry.id}`)
          .class(styles.open)
          .on('click', DiscoverMessage.Selected({ id: entry.id }))
          .children(entry.name),
        switchButton(h, entry, { pending, page: false }),
      ),
      h.p.class(styles.pitch).children(entry.pitch ?? entry.description),
      h.div
        .class(styles.meta)
        .children(
          h.span.class(isOn(entry) ? panelClasses.chipSuccess : panelClasses.chip).children(stateWord(entry)),
          signatureBadge(h, entry),
          entry.features.length === 0 ? null : h.span.children(`${entry.features.length} ${entry.features.length === 1 ? 'feature' : 'features'}`),
          entry.tags[0] === undefined ? null : h.span.children(pluginTagTitles[entry.tags[0]]),
        ),
    )

/** The categories bar: every tag with how many plugins carry it, one picked at a time (Raycast's store categories). */
const tagBar = (h: Html.H<DiscoverMessage>, entries: ReadonlyArray<MarketEntry>, picked: string) => {
  const counts = new Map<PluginTag, number>()
  for (const entry of entries) for (const tag of entry.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  const tags = [...counts.entries()].sort((left, right) => right[1] - left[1])
  return h.div
    .attr('role', 'group')
    .attr('aria-label', 'Category')
    .attr('id', 'discover-tags')
    .class(styles.tags)
    .children(
      h.button
        .key('(all)')
        .attr('type', 'button')
        .attr('data-tag', '')
        .attr('aria-pressed', String(picked === ''))
        .class(styles.tag)
        .on('click', DiscoverMessage.TagPicked({ tag: '' }))
        .children('All', h.span.class(styles.tagCount).children(String(entries.length))),
      ...tags.map(([tag, count]) =>
        h.button
          .key(tag)
          .attr('type', 'button')
          .attr('data-tag', tag)
          .attr('aria-pressed', String(picked === tag))
          .class(styles.tag)
          .on('click', DiscoverMessage.TagPicked({ tag: picked === tag ? '' : tag }))
          .children(pluginTagTitles[tag], h.span.class(styles.tagCount).children(String(count))),
      ),
    )
}

const stateMatches = (state: DiscoverModel['state'], entry: MarketEntry) => {
  if (state === 'all') return true
  if (state === 'available') return entry.status === 'available'
  if (state === 'on') return isOn(entry)
  return !isOn(entry) && entry.status !== 'available'
}

/**
 * The index's line above the grid: said only when it did not answer, with the fetch again. One that never answered is
 * a quiet line, since the built-in plugins below are all there is to lose; `mao plugins discover` still names its address and setting.
 */
const indexNote = (h: Html.H<DiscoverMessage>, index: MarketIndexStatus | null) => {
  if (index === null || (index.state !== 'stale' && index.state !== 'unreachable')) return null
  const unreachable = index.state === 'unreachable'
  return h.div
    .attr('id', 'discover-index')
    .attr('role', 'status')
    .class(styles.indexNote)
    .children(
      h.span.children(unreachable ? 'More plugins could not load. Try again later.' : (index.detail ?? 'Showing the plugins fetched earlier.')),
      h.button
        .attr('type', 'button')
        .class(buttonClasses.ghostSm)
        .on('click', DiscoverMessage.Refreshed())
        .children(unreachable ? 'Retry' : 'Refresh'),
    )
}

/** A plugin being installed asks for permissions: the person allows them here, or cancels. */
const grantView = (h: Html.H<DiscoverMessage>, model: DiscoverModel) => {
  const grant = model.grant
  if (grant === null) return null
  const name = model.entries.find(entry => entry.id === grant.id)?.name ?? grant.id
  return h.div
    .attr('id', 'discover-grant')
    .attr('role', 'alertdialog')
    .attr('aria-label', `${name} asks for permissions`)
    .class(styles.grant)
    .children(
      h.p.class(styles.grantText).children(`${name} asks for`),
      h.div.class(panelClasses.chips).children(...grant.missing.map(token => h.span.key(token).class(panelClasses.chip).children(token))),
      h.div.class(styles.grantActions).children(
        h.button
          .attr('type', 'button')
          .class(buttonClasses.primarySm)
          .on('click', DiscoverMessage.Install({ id: grant.id, source: grant.source, grant: grant.missing }))
          .children('Allow and install'),
        h.button.attr('type', 'button').class(buttonClasses.ghostSm).on('click', DiscoverMessage.GrantCancelled()).children('Cancel'),
      ),
    )
}

const visibleOf = (model: DiscoverModel) =>
  model.entries.filter(
    entry => (model.tag === '' || entry.tags.some(tag => tag === model.tag)) && stateMatches(model.state, entry) && matchesMarketQuery(entry, model.query),
  )

const listView = (h: Html.H<DiscoverMessage>, model: DiscoverModel) => {
  const visible = visibleOf(model)
  return [
    h.div.class(panelClasses.toolbar).children(
      h.label.class(srOnly).attr('for', 'discover-search').children('Search plugins'),
      h.input
        .class(panelClasses.search)
        .attr('id', 'discover-search')
        .attr('type', 'search')
        .attr('autocomplete', 'off')
        .attr('placeholder', 'Search plugins and features')
        .value(model.query)
        .on('input', ({ value }) => DiscoverMessage.Searched({ query: value })),
      PanelParts.segmented(h, {
        label: 'State',
        value: model.state,
        marker: 'data-discover-state',
        options: [
          { value: 'all', label: 'All' },
          { value: 'on', label: 'On' },
          { value: 'off', label: 'Off' },
          ...(model.state === 'available' || model.entries.some(entry => entry.status === 'available') ? [{ value: 'available', label: 'Not installed' }] : []),
        ],
        onPick: state => DiscoverMessage.StatePicked({ state }),
      }),
    ),
    indexNote(h, model.index),
    tagBar(h, model.entries, model.tag),
    visible.length === 0
      ? PanelParts.empty(h, {
          title: model.query === '' ? 'No plugin in this category' : `No plugin matches “${model.query}”`,
          action: { label: 'Clear filters', onPress: DiscoverMessage.TagPicked({ tag: '' }) },
          marker: 'data-discover-empty',
        })
      : h.ul
          .attr('id', 'discover-plugins')
          .class(styles.grid)
          .children(...visible.map(entry => cardView(h, entry, model.pending === entry.id))),
  ]
}

const shotView = (h: Html.H<DiscoverMessage>, entry: MarketEntry, file: string, shot: typeof Shot.Type | undefined) =>
  h.li
    .key(file)
    .class(/phone/iu.test(file) ? `${styles.shot} ${styles.shotPhone}` : styles.shot)
    .children(
      shot?.src === null || shot?.src === undefined
        ? h.div
            .class(`${styles.shotFrame} ${styles.shotNote}`)
            .attr('data-shot', file)
            .attr('role', shot === undefined ? 'status' : undefined)
            .children(shot === undefined ? 'Loading screenshot…' : shot.error)
        : h.img
            .class(styles.shotFrame)
            .attr('data-shot', file)
            .attr('alt', `${entry.name}: ${file.split('/').at(-1) ?? file}`)
            .attr('src', shot.src),
    )

/** VS Code's Feature Contributions, from `plugins.anatomy`: what turning it on puts on screen and on the command line. */
const addsView = (h: Html.H<DiscoverMessage>, anatomy: PluginAnatomy) => {
  const groups = [
    { label: 'Panels and views', items: anatomy.ui.filter(each => each.kind === 'panel' || each.kind === 'settings').map(each => each.title) },
    { label: 'Commands', items: anatomy.ui.filter(each => each.kind === 'page-command' || each.kind === 'composer-command').map(each => each.title) },
    { label: 'CLI', items: anatomy.cli.map(each => `mao ${each.command}`) },
    {
      label: 'Agent tools',
      items: anatomy.operations.length === 0 ? [] : [`${anatomy.operations.length} ${anatomy.operations.length === 1 ? 'operation' : 'operations'}`],
    },
    { label: 'Settings', items: anatomy.settings.length === 0 ? [] : [`${anatomy.settings.length} ${anatomy.settings.length === 1 ? 'setting' : 'settings'}`] },
  ].filter(group => group.items.length > 0)
  if (groups.length === 0) return null
  return h.section
    .attr('id', 'discover-adds')
    .class(panelClasses.section)
    .children(
      h.h3.class(panelClasses.sectionTitle).children('Adds'),
      h.ul.class(styles.adds).children(
        ...groups.map(group =>
          h.li
            .key(group.label)
            .class(styles.addsItem)
            .children(
              h.span.class(styles.addsLabel).children(group.label),
              h.div.class(panelClasses.chips).children(...group.items.slice(0, 8).map(item => h.span.key(item).class(panelClasses.chip).children(item))),
            ),
        ),
      ),
    )
}

/** The steps' answer: still being read, the read's own refusal, or this plugin's steps. */
const stepsView = (h: Html.H<DiscoverMessage>, steps: ReadonlyArray<OnboardingStepStatus>, model: DiscoverModel) => {
  if (model.stepsError !== '') return h.p.attrs({ id: 'discover-steps', role: 'alert' }).class(panelClasses.note).children(model.stepsError)
  if (!model.stepsLoaded) return h.p.attrs({ id: 'discover-steps', role: 'status' }).class(panelClasses.note).children('Reading setup steps…')
  if (steps.length === 0) return null
  return h.section
    .attr('id', 'discover-steps')
    .class(panelClasses.section)
    .children(h.h3.class(panelClasses.sectionTitle).children('Setup'), render(h, CatalogView.guidedSteps(DiscoverSteps.guided(steps))))
}

const detailView = (h: Html.H<DiscoverMessage>, entry: MarketEntry, model: DiscoverModel) => {
  const anatomy = model.anatomy?.id === entry.id ? model.anatomy : null
  const impact = model.impact?.id === entry.id ? model.impact : null
  const goesWith = impact === null ? [] : [...impact.turnsOff, ...impact.degrades]
  const files = entry.screenshots.slice(0, shownPairs).flatMap(pair => [pair.desktop])
  return h.section
    .attr('id', 'discover-detail')
    .attr('data-view', 'detail')
    .attr('data-plugin', entry.id)
    .class(styles.detail)
    .children(
      h.button
        .attr('type', 'button')
        .attr('id', 'discover-back')
        .class(`${buttonClasses.ghostSm} ${styles.back}`)
        .on('click', DiscoverMessage.Closed())
        .children('← All plugins'),
      h.div.class(styles.hero).children(
        h.span.attr('aria-hidden', 'true').class(`${styles.glyph} ${styles.heroGlyph}`).children(glyphOf(entry)),
        h.div.class(styles.cardMain).children(
          h.h2.class(styles.heroTitle).children(entry.name),
          h.div.class(styles.meta).children(
            h.span
              .class(isOn(entry) ? panelClasses.chipSuccess : panelClasses.chip)
              .attr('data-state', entry.status)
              .children(stateWord(entry)),
            signatureBadge(h, entry),
            entry.version === null ? null : h.span.children(`v${entry.version}`),
            h.span.children(entry.kind === 'builtin' ? 'Built in' : entry.source),
            ...entry.tags.map(tag => h.span.key(tag).children(pluginTagTitles[tag])),
          ),
        ),
        h.div.class(styles.heroActions).children(switchButton(h, entry, { pending: model.pending === entry.id, page: true })),
      ),
      h.p.class(panelClasses.sectionNote).children(entry.pitch ?? entry.description),
      goesWith.length === 0
        ? null
        : h.p
            .attr('id', 'discover-impact')
            .class(styles.impact)
            .children(
              impact === null || impact.turnsOff.length === 0 ? '' : `Turning it off also turns off ${impact.turnsOff.join(', ')}. `,
              impact === null || impact.degrades.length === 0 ? '' : `${impact.degrades.join(', ')} lose${impact.degrades.length === 1 ? 's' : ''} a feature.`,
            ),
      files.length === 0
        ? null
        : h.ul
            .attr('id', 'discover-shots')
            .attr('aria-label', 'Screenshots')
            .class(styles.strip)
            .children(...files.map(file => shotView(h, entry, file, model.shots[file]))),
      anatomy === null ? null : addsView(h, anatomy),
      entry.features.length === 0
        ? null
        : h.section
            .attr('id', 'discover-features')
            .class(panelClasses.section)
            .children(
              h.h3.class(panelClasses.sectionTitle).children('Features'),
              h.ul.class(styles.features).children(
                ...entry.features.map(feature =>
                  h.li
                    .key(feature.id)
                    .class(styles.feature)
                    .attr('data-feature', feature.id)
                    .children(
                      h.p.class(styles.featureTitle).children(feature.title),
                      h.p.class(panelClasses.note).children(feature.summary),
                      h.div
                        .class(panelClasses.chips)
                        .children(...feature.surfaces.map(surface => h.span.key(surface).class(panelClasses.chip).children(surface))),
                    ),
                ),
              ),
            ),
      entry.useCases.length === 0
        ? null
        : h.section
            .attr('id', 'discover-use-cases')
            .class(panelClasses.section)
            .children(
              h.h3.class(panelClasses.sectionTitle).children('Use cases'),
              h.ol.class(panelClasses.note).children(...entry.useCases.map(text => h.li.key(text).children(text.replaceAll('**', '')))),
            ),
      stepsView(h, DiscoverSteps.of(model.steps, entry.id), model),
      model.detailError === '' ? null : h.p.attrs({ id: 'discover-detail-error', role: 'alert' }).class(panelClasses.note).children(model.detailError),
    )
}

/** Opening a plugin's page reads what it adds, what turning it off would take, and its first screenshots. */
const openReads = (entry: MarketEntry | undefined) =>
  entry === undefined
    ? []
    : [
        ...(entry.kind === 'index' ? [] : [LoadAnatomy.make({ id: entry.id })]),
        ...(isOn(entry) ? [LoadImpact.make({ id: entry.id })] : []),
        ...entry.screenshots.slice(0, shownPairs).map(pair => LoadShot.make({ id: entry.id, file: pair.desktop })),
      ]

/** Under the header: the read's refusal, the read still running, a plugin's page, or the grid. */
const bodyView = (h: Html.H<DiscoverMessage>, model: DiscoverModel) => {
  if (model.error !== '')
    return PanelParts.error(h, {
      id: 'discover-error',
      message: model.error,
      recovery: 'Check that the plugin manager is on: mao plugins list',
      action: { label: 'Retry', onPress: DiscoverMessage.Retried() },
    })
  if (!model.loaded) return PanelParts.loading(h, { label: 'Reading the plugins', marker: 'data-discover-loading' })
  const selected = model.selected === null ? undefined : model.entries.find(entry => entry.id === model.selected)
  return selected === undefined ? listView(h, model) : detailView(h, selected, model)
}

/**
 * A page opened from a card starts at its top, like a pushed screen (Raycast, the App Store): the panel's scroller still
 * holds the grid's position otherwise, and a phone would open a plugin halfway down its page.
 */
const toTop = () => globalThis.document?.getElementById('discover')?.scrollIntoView?.({ block: 'start' })

const DiscoverDef = Html.component({ name: 'Discover', model: DiscoverModel, message: DiscoverMessage, events })

const stateOf = (value: string): DiscoverModel['state'] => (value === 'on' || value === 'off' || value === 'available' ? value : 'all')

export const DiscoverNoDeps = DiscoverDef.make({
  init: $ =>
    $.set({
      entries: [],
      loaded: false,
      error: '',
      steps: [],
      stepsLoaded: false,
      stepsError: '',
      query: PageUrl.read().discoverQ,
      tag: PageUrl.read().discoverTag,
      state: PageUrl.read().discoverState,
      index: null,
      grant: null,
      selected: PageUrl.read().discover === '' ? null : PageUrl.read().discover,
      anatomy: null,
      impact: null,
      detailError: '',
      shots: {},
      pending: null,
      notice: null,
    }).run(LoadCatalog.make({ refresh: false }), LoadSteps.make()),
  update: {
    CatalogLoaded: ($, { entries, catalog }) => {
      const first = !$.model.loaded
      const next = $.evolve({ entries, loaded: true, error: '', index: catalog ?? null })
      return first && $.model.selected !== null ? next.run(...openReads(entries.find(entry => entry.id === $.model.selected))) : next
    },
    CatalogFailed: ($, { message }) => $.evolve({ loaded: true, error: message }),
    Retried: $ => $.evolve({ loaded: false, error: '' }).run(LoadCatalog.make({ refresh: false })),
    Refreshed: $ => $.run(LoadCatalog.make({ refresh: true })),
    LoadedSteps: ($, { steps }) => $.evolve({ steps, stepsLoaded: true, stepsError: '' }),
    StepsFailed: ($, { message }) => $.evolve({ stepsLoaded: true, stepsError: message }),
    // The search, the category and the state are a link's to share: each keystroke refines the entry it is on.
    Searched: ($, { query }) => {
      PageUrl.write({ discoverQ: query === '' ? null : query })
      return $.evolve({ query })
    },
    // "All" (or Clear filters) starts over: no category, no state, no words.
    TagPicked: ($, { tag }) => {
      if (tag !== '') {
        PageUrl.write({ discoverTag: tag })
        return $.evolve({ tag })
      }
      PageUrl.write({ discoverTag: null, discoverQ: null, discoverState: null })
      return $.evolve({ tag, query: '', state: 'all' })
    },
    StatePicked: ($, { state }) => {
      const picked = stateOf(state)
      PageUrl.write({ discoverState: picked === 'all' ? null : picked })
      return $.evolve({ state: picked })
    },
    Selected: ($, { id }) => {
      PageUrl.write({ discover: id }, 'push')
      toTop()
      return $.evolve({ selected: id, notice: null, anatomy: null, impact: null, detailError: '' }).run(
        ...openReads($.model.entries.find(entry => entry.id === id)),
      )
    },
    Closed: $ => {
      PageUrl.write({ discover: null }, 'push')
      toTop()
      return $.evolve({ selected: null, notice: null })
    },
    OpenedByUrl: ($, { id, query, tag, state }) => {
      const filtered = $.evolve({ query, tag, state: stateOf(state) })
      if (id === ($.model.selected ?? '')) return filtered
      const next = filtered.evolve({ selected: id === '' ? null : id, notice: null, anatomy: null, impact: null, detailError: '' })
      return id === '' ? next : next.run(...openReads($.model.entries.find(entry => entry.id === id)))
    },
    AnatomyLoaded: ($, { id, anatomy }) => (id === $.model.selected ? $.evolve({ anatomy }) : $),
    ImpactLoaded: ($, { id, impact }) => (id === $.model.selected ? $.evolve({ impact }) : $),
    DetailFailed: ($, { id, message }) => (id === $.model.selected ? $.evolve({ detailError: message }) : $),
    ShotLoaded: ($, { file, src }) => $.evolve({ shots: { ...$.model.shots, [file]: { src, error: '' } } }),
    ShotFailed: ($, { file, message }) => $.evolve({ shots: { ...$.model.shots, [file]: { src: null, error: message } } }),
    Toggle: ($, { id, enable }) => ($.model.pending === null ? $.evolve({ pending: id, notice: null }).run(Toggle.make({ id, enable })) : $),
    Toggled: ($, { id, result }) => {
      const next = $.evolve({ pending: null, grant: null, notice: { tone: 'info', message: wroteText(result) } }).run(
        LoadCatalog.make({ refresh: false }),
        LoadSteps.make(),
      )
      return id === $.model.selected ? next.run(LoadImpact.make({ id })) : next
    },
    FailedWrite: ($, { message }) => $.evolve({ pending: null, grant: null, notice: { tone: 'error', message } }),
    Install: ($, args) => ($.model.pending === null ? $.evolve({ pending: args.id, grant: null, notice: null }).run(InstallFromIndex.make(args)) : $),
    AskedGrant: ($, grant) => $.evolve({ pending: null, grant }),
    GrantCancelled: $ => $.evolve({ grant: null }),
  },
  subscriptions: () => [
    // The open plugin's page is a place a link can name, so Back and Forward are that choice again. Read once more as it
    // starts: a tab shown again draws this view before the page puts its parameters back, and that word may come first.
    Subscription.make(
      'discoverUrl',
      Stream.merge(Stream.make(undefined), PageUrl.changes).pipe(
        Stream.map(() => {
          const url = PageUrl.read()
          return DiscoverMessage.OpenedByUrl({ id: url.discover, query: url.discoverQ, tag: url.discoverTag, state: url.discoverState })
        }),
      ),
    ),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'discover')
      .attr('data-panel-page', '')
      .class(panelClasses.page)
      .children(
        PanelParts.header(h, { title: 'Discover', count: model.loaded ? model.entries.length : undefined }),
        model.notice === null
          ? null
          : h.div.attr('id', 'discover-notice').children(render(h, CatalogView.notice({ tone: model.notice.tone, message: model.notice.message }))),
        grantView(h, model),
        bodyView(h, model),
      ),
})

/** Discover on Effect UI: its Commands read and switch through the page's connection, provided by the island. */
export const component = DiscoverNoDeps.pipe(
  Component.provide([LoadCatalog.layer, LoadSteps.layer, LoadAnatomy.layer, LoadImpact.layer, LoadShot.layer, Toggle.layer, InstallFromIndex.layer]),
)
