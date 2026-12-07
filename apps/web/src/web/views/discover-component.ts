import { Command, Component, Subscription, UiSchema, type View } from '@effect/ui'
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
import { PluginTag, pluginTagTitles } from '@maocode/runtime-contracts/plugin-tag'
import { iconMasks, isMask } from '@maocode/web-plugin/icons'
import { InlineMarkdown } from '@maocode/web-plugin/markdown'
import { panelClasses, PanelParts } from '@maocode/web-plugin/panel'
import { SelectField } from '@maocode/web-plugin/select-field'
import { PanelUrl } from '@maocode/web-plugin/url-state'
import { Effect, Option, Schema, Stream } from 'effect'
import { srOnly } from '../design/common.ts'
import { css } from '../design/css.ts'
import { IslandEvents, IslandParams } from '../effect-ui/island.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { DiscoverGroup, DiscoverLayout, DiscoverStateFilter, PageUrl } from '../url-state.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { toastClasses } from '../ui/toast-classes.ts'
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

/** The thread's image gallery, loaded with the first screenshot opened: full screen, ← →, a strip, Escape. */
export const DiscoverGallery = Component.lazy('ImageGallery', () => import('./image-gallery-component.ts').then(module => module.ImageGallery))

/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const events = IslandEvents

/** How large the grid draws its cards: Notion's gallery Card size and Raycast's grid `itemSize`, three steps. */
const CardSize = Schema.Literals(['small', 'medium', 'large'])
type CardSize = typeof CardSize.Type

/**
 * The card size is this panel's own (`p.discover.<panel>.size`): two Discover panels draw at their own sizes (rule 7),
 * and a link carries it. The page-wide search and filters stay in `PageUrl`.
 */
export const discoverUrl = PanelUrl.make({ plugin: 'discover', fields: { size: CardSize }, defaults: { size: 'medium' } })

/** How many screenshot pairs a plugin's page reads: the strip shows these, the rest stay on the docs page. */
const shownPairs = 4

export const DiscoverMessage = UiSchema.TaggedEnum({
  /** `catalog`: where the public catalog stands; absent when the answer carries none. */
  /** `select`: the plugin the panel was opened on (`params.plugin`, the Agent toolkit's owner links), shown once loaded. */
  CatalogLoaded: { entries: Schema.Array(MarketEntry), catalog: Schema.optionalKey(MarketIndexStatus), select: Schema.optionalKey(Schema.String) },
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
  LayoutPicked: { layout: Schema.String },
  GroupPicked: { group: Schema.String },
  SizePicked: { size: Schema.String },
  /** Display pressed (Linear's Display): the menu holding the view, the size, the grouping and, on a phone, the filters. */
  DisplayToggled: {},
  DisplayClosed: {},
  /** The panel's own URL state, read as it opens and on Back or Forward. */
  SizeByUrl: { size: CardSize },
  Selected: { id: Schema.String },
  /** Back to the list from a plugin's page. */
  Closed: {},
  /** The address bar moved (Back or Forward): the plugin page, search, category, state, layout and grouping it names now. */
  OpenedByUrl: { id: Schema.String, query: Schema.String, tag: Schema.String, state: Schema.String, layout: Schema.String, group: Schema.String },
  AnatomyLoaded: { id: Schema.String, anatomy: PluginAnatomy },
  ImpactLoaded: { id: Schema.String, impact: PluginImpact },
  /** A detail read refused: the page still stands, the section says why. */
  DetailFailed: { id: Schema.String, message: Schema.String },
  ShotLoaded: { file: Schema.String, src: Schema.String },
  /** A screenshot pressed: the gallery opens on it, full screen (the thread's image gallery). */
  ShotOpened: { index: Schema.Number },
  GalleryStepped: { delta: Schema.Number },
  GalleryClosed: {},
  /** A badge or category on a plugin's page pressed: the grid, filtered by it. */
  FacetOpened: { facet: Schema.String },
  ShotFailed: { file: Schema.String, message: Schema.String },
  /** The write to run: the switch on a card or a page, or the toast's Undo (`undo`), which offers no second Undo. */
  Toggle: { id: Schema.String, enable: Schema.Boolean, undo: Schema.optionalKey(Schema.Boolean) },
  /** The write landed: `adds` names what enabling put on screen (its panels, then a count of its commands). */
  Toggled: { id: Schema.String, result: ChangeResult, enable: Schema.Boolean, adds: Schema.Array(Schema.String), undo: Schema.Boolean },
  /** The current setup step writes one setting: Settings opens searched for it. */
  SetUpPressed: { key: Schema.String },
  ToastExpired: { id: Schema.Number },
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
      const asked = Option.match(yield* Effect.serviceOption(IslandParams), { onNone: () => '', onSome: params => params['plugin'] ?? '' })
      return ({ refresh }: { readonly refresh: boolean }) =>
        client.invoke(pluginsCatalog, refresh ? { refresh } : {}).pipe(
          Effect.match({
            onSuccess: catalog =>
              asked === ''
                ? DiscoverMessage.CatalogLoaded({ entries: catalog.entries, catalog: catalog.catalog })
                : DiscoverMessage.CatalogLoaded({ entries: catalog.entries, catalog: catalog.catalog, select: asked }),
            onFailure: error => DiscoverMessage.CatalogFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** How many catalog reads wait for a switched plugin to show its new state before the page says it did not. */
const confirmReads = 3

/**
 * The catalog read again a moment later, while a switched plugin still shows its old state: the write answered before
 * the plugins' new generation finished loading (owner round 36: the button flipped back to Enable for a second).
 */
export class ConfirmCatalog extends Command.Service<ConfirmCatalog>()('discover/ConfirmCatalog', {
  args: { attempt: Schema.Number },
  success: DiscoverMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        Effect.sleep('400 millis').pipe(
          Effect.andThen(client.invoke(pluginsCatalog, {})),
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
  args: { id: Schema.String, enable: Schema.Boolean, undo: Schema.Boolean },
  success: DiscoverMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      // What enabling put on screen, for the toast: a plugin whose anatomy cannot be read still says it is enabled.
      const addsOf = (id: string) =>
        client.invoke(pluginsAnatomy, { id }).pipe(
          Effect.map(addedBy),
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        )
      return ({ id, enable, undo }: { readonly id: string; readonly enable: boolean; readonly undo: boolean }) =>
        (enable ? client.invoke(pluginsEnable, { id }) : client.invoke(pluginsDisable, { id })).pipe(
          Effect.flatMap(result => Effect.map(enable ? addsOf(id) : Effect.succeed([]), adds => ({ result, adds }))),
          Effect.match({
            onSuccess: ({ result, adds }) => DiscoverMessage.Toggled({ id, result, enable, adds: [...adds], undo }),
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
          Effect.map(result =>
            DiscoverMessage.Toggled({
              id: args.id,
              result: { id: result.id, files: result.files, generation: result.generation },
              enable: true,
              adds: [],
              undo: false,
            }),
          ),
          Effect.catchTag('PluginPermissionsMissing', error =>
            Effect.succeed(DiscoverMessage.AskedGrant({ id: args.id, source: args.source, missing: [...args.grant, ...error.missing] })),
          ),
          Effect.catch(error => Effect.succeed(DiscoverMessage.FailedWrite({ message: describeError(error) }))),
        )
    }),
  )
}

/** How long the toast stays: Linear's and the rail's six seconds. */
const toastFor = '6 seconds'

/** The toast leaves after `toastFor`; its id keeps an older timer from dismissing a newer toast. */
export class ExpireToast extends Command.Service<ExpireToast>()('discover/ExpireToast', { args: { id: Schema.Number }, success: DiscoverMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ id }: { readonly id: number }) => Effect.as(Effect.sleep(toastFor), DiscoverMessage.ToastExpired({ id }))),
  )
}

/** What a plugin puts on screen, in a toast's words: its panels by name, then how many commands it adds. */
const addedBy = (anatomy: PluginAnatomy): ReadonlyArray<string> => {
  const panels = anatomy.ui.filter(each => each.kind === 'panel').map(each => each.title)
  const commands = anatomy.ui.filter(each => each.kind === 'page-command' || each.kind === 'composer-command').length
  return [...panels.slice(0, 2), ...(commands === 0 ? [] : [`${commands} ${commands === 1 ? 'command' : 'commands'}`])]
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
  layout: DiscoverLayout,
  group: DiscoverGroup,
  size: CardSize,
  /** Whether the Display menu is open: transient, so never in the URL. */
  display: Schema.Boolean,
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
  /** The screenshot the gallery shows, by its place in the page's strip; `null` while it is closed. */
  gallery: Schema.NullOr(Schema.Number),
  /** The plugin a switch is in flight for: its button says so and does not take a second press. */
  pending: Schema.NullOr(Schema.String),
  /**
   * A switch the write accepted, waiting for the catalog to show the plugin in its new state: the button keeps saying
   * Enabling… and the toast waits, so neither claims a state the plugins have not reached.
   */
  settling: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      enable: Schema.Boolean,
      installed: Schema.Boolean,
      adds: Schema.Array(Schema.String),
      undo: Schema.Boolean,
      reads: Schema.Number,
    }),
  ),
  /** The last write's refusal, in the operation's own words. */
  notice: Schema.NullOr(Schema.Struct({ tone: Schema.Literals(['error']), message: Schema.String })),
  /** What the last write did, as the toast says it; `undo` offers the switch back. */
  toast: Schema.NullOr(
    Schema.Struct({ id: Schema.Number, plugin: Schema.String, text: Schema.String, adds: Schema.String, undo: Schema.NullOr(Schema.Boolean) }),
  ),
  toastSeq: Schema.Number,
})
type DiscoverModel = typeof DiscoverModel.Type

const isOn = (entry: MarketEntry) => entry.status === 'enabled'

const styles = {
  setUp: css.class({ alignSelf: 'flex-start', phone: { minHeight: '44px' } }),
  grid: css.class({ display: 'grid', margin: 0, padding: 0, listStyle: 'none' }),
  // Each size is a column width (Finder's and Raycast's grids): small fits two across a phone, large one across a laptop's half.
  gridSmall: css.class({
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(200px, 100%), 1fr))',
    gap: 1,
    phone: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  }),
  gridMedium: css.class({ gridTemplateColumns: 'repeat(auto-fill, minmax(min(300px, 100%), 1fr))', gap: 1.5 }),
  gridLarge: css.class({ gridTemplateColumns: 'repeat(auto-fill, minmax(min(440px, 100%), 1fr))', gap: 2 }),
  // A small card is VS Code's Marketplace tile: the plugin's glyph square beside its name, no screenshot (a 200 px crop
  // of a window shows nothing), the pitch, then the state and the switch on one line.
  cardBodySmall: css.class({ padding: 1.25, flex: '1 1 auto' }),
  glyphTile: css.class({ display: 'grid', placeItems: 'center', flex: 'none' }),
  glyphSmall: css.class({
    width: '32px',
    height: '32px',
    borderRadius: 'md',
    '& > span': { width: '18px', height: '18px' },
  }),
  metaEnd: css.class({ marginInlineStart: 'auto' }),
  // A plugin with no screenshot at medium or large: Obsidian's card, its glyph beside its name, a longer pitch in the
  // room a picture would take, the badges at the foot so a row of cards still ends on one line.
  glyphCompact: css.class({ width: '40px', height: '40px', borderRadius: 'lg', '& > span': { width: '22px', height: '22px' } }),
  pitchLong: css.class({ maxHeight: '5.6em' }),
  metaFoot: css.class({ marginTop: 'auto' }),
  card: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    transitionProperty: 'border-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'hover',
    _hover: { borderColor: 'border-strong', '& [data-card-title]': { textDecoration: 'underline' } },
    '&:focus-within [data-card-title]': { textDecoration: 'underline' },
    '&:has([data-card-title]:active)': { transform: 'scale(0.99)' },
  }),
  cardBody: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, padding: 1.5 }),
  // Steam's capsule and the App Store's search result: the plugin's first screenshot leads its card, cropped to its top left.
  thumb: css.class({
    display: 'grid',
    placeItems: 'center',
    aspectRatio: '16 / 9',
    overflow: 'hidden',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  // A phone crops the picture to a strip, so the card stays short; a large card keeps the whole 16:9 frame.
  thumbStrip: css.class({ phone: { aspectRatio: '2 / 1' } }),
  // The frame's grey, only under a screenshot or while one is read: a tint (`tones`) would lose to it in the one stylesheet.
  muted: css.class({ backgroundColor: 'bg-muted', color: 'fg-muted' }),
  // A whole 1280 px window shrunk to a card is unreadable: the card shows the top of the panel, past the sidebar, larger.
  thumbImage: css.class({ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top left', transformOrigin: '72% 0' }),
  thumbZoom: css.class({ transform: 'scale(1.6)' }),
  // A large card has the room to show more of the window.
  thumbZoomLarge: css.class({ transform: 'scale(1.25)' }),
  cardHead: css.class({ display: 'flex', alignItems: 'center', gap: 1.25, minWidth: 0 }),
  // A row's or a page's picture: the 16:9 frame of the card's screenshot, or the plugin's glyph centred in its tint.
  tile: css.class({
    boxSizing: 'border-box',
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    aspectRatio: '16 / 9',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderRadius: 'md',
    '& > span': { width: '40%', height: '40%' },
  }),
  // A row's picture: Steam's search-result capsule, the card's screenshot at a list's size.
  tileRow: css.class({ width: '120px', phone: { width: '72px' } }),
  tileHero: css.class({ width: '96px' }),
  tileImage: css.class({ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'top left', transform: 'scale(1.6)', transformOrigin: '72% 0' }),
  // A tile with no screenshot: its tint shows, not the grey frame.
  tileTinted: css.class({ borderColor: 'transparent' }),
  tileEdge: css.class({ borderColor: 'border' }),
  cardMain: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  open: css.class({
    display: 'flex',
    alignItems: 'center',
    flex: '1 1 auto',
    minWidth: 0,
    minHeight: '28px',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    fontWeight: 'semibold',
    textAlign: 'start',
    cursor: 'pointer',
    // The whole card opens the page (owner round 34 item 7): the title's hit area covers the card, its buttons sit above.
    _after: { content: '""', position: 'absolute', inset: 0, zIndex: 0 },
    // The page's press feedback scales a pressed button, and a transform makes it the box its hit area fills: the area
    // shrank to the title under the pointer and the release landed on the pitch, so a press on the card opened nothing.
    // The card takes the press instead (`card`).
    '&:not(:disabled):active': { transform: 'none' },
    _focusVisible: { outline: 'none' },
    phone: { minHeight: '44px' },
  }),
  openText: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  // The card's ring when its title has the keys: the title's own ring would hug the name only.
  cardFocus: css.class({
    '&:has(:focus-visible[data-card-title])': { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent', outlineOffset: '1px' },
  }),
  relative: css.class({ position: 'relative' }),
  pitch: css.class({
    margin: 0,
    color: 'fg-muted',
    fontSize: 'sm',
    lineHeight: 'snug',
    overflow: 'hidden',
  }),
  // Two lines of pitch, so every card in a row has the same height.
  pitchShort: css.class({ maxHeight: '2.8em' }),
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
  toastAdds: css.class({ marginInlineStart: '8px', color: 'fg-muted' }),
  row: css.class({ position: 'relative' }),
  // One switch width down the list, so Enable and Disable line up (Steam's price column).
  rowSwitch: css.class({ '& > button[data-toggle], & > button[data-install]': { minWidth: '84px', justifyContent: 'center', phone: { minWidth: '72px' } } }),
  // A phone row keeps the name, the pitch and the switch: the badges would squeeze the name to a few letters.
  rowMeta: css.class({ phone: { display: 'none' } }),
  // One line of pitch on a desktop row; two on a phone, where the row is narrow (Steam's and the App Store's phone rows).
  rowPitch: css.class({
    margin: 0,
    color: 'fg-muted',
    fontSize: 'sm',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    phone: { whiteSpace: 'normal', lineHeight: 'snug', maxHeight: '2.75em' },
  }),
  groups: css.class({ display: 'flex', flexDirection: 'column', gap: 2.5, minWidth: 0 }),
  groupTitle: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, margin: 0, fontSize: 'md', fontWeight: 'medium', color: 'fg' }),
  // The toolbar's end: the Display button and, under it, its menu.
  displayAnchor: css.class({ position: 'relative', marginInlineStart: 'auto', flex: 'none' }),
  displayButton: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.75, phone: { minHeight: '44px', minWidth: '44px' } }),
  displayDot: css.class({ width: '6px', height: '6px', borderRadius: 'full', backgroundColor: 'accent' }),
  // Backlog's Display popover (Linear's): under the button's end, never a strip that pushes the grid.
  displayMenu: css.class({
    position: 'absolute',
    top: 'calc(100% + 4px)',
    right: 0,
    zIndex: 4,
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    width: '320px',
    boxSizing: 'border-box',
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    fontSize: 'sm',
    phone: { position: 'fixed', top: 'auto', bottom: '8px', left: '8px', right: '8px', width: 'auto', maxHeight: '70vh', overflowY: 'auto' },
  }),
  displayRow: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, minWidth: 0 }),
  displayLabel: css.class({ color: 'fg-muted', flex: 'none' }),
  // The filters live in the toolbar on a desktop and in Display on a phone, so the results start above the fold.
  wideOnly: css.class({ phone: { display: 'none' } }),
  phoneOnly: css.class({ display: 'none', phone: { display: 'flex' } }),
  menuTags: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, minWidth: 0 }),
  // A chip nothing matches under the other filters stays in place, quiet, so the bar never reflows as they change.
  tagEmpty: css.class({ '&[data-empty]': { opacity: 0.55 } }),
  tagRule: css.class({ alignSelf: 'stretch', width: '1px', marginInline: 0.5, backgroundColor: 'border', flex: 'none' }),
  detail: css.class({ display: 'flex', flexDirection: 'column', gap: 2.5, minWidth: 0 }),
  hero: css.class({
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr) auto',
    alignItems: 'start',
    gap: 1.5,
    phone: { gridTemplateColumns: 'auto minmax(0, 1fr)' },
  }),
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
  shotButton: css.class({
    display: 'block',
    width: '100%',
    padding: 0,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    cursor: 'zoom-in',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
  }),
  summary: css.class({ margin: 0, color: 'fg', fontSize: 'md', lineHeight: 'snug', maxWidth: '72ch' }),
  keyFeatures: css.class({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(320px, 100%), 1fr))',
    gap: 1,
    margin: 0,
    paddingInlineStart: '20px',
    color: 'fg',
    fontSize: 'sm',
    lineHeight: 'snug',
  }),
  facetButton: css.class({
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'inherit',
    font: 'inherit',
    cursor: 'pointer',
    _hover: { color: 'fg', textDecoration: 'underline' },
    phone: { minHeight: '44px' },
  }),
  technical: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    minWidth: 0,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    paddingTop: 2,
    '& > summary': { cursor: 'pointer', fontSize: 'md', fontWeight: 'medium', color: 'fg', minHeight: '28px', phone: { minHeight: '44px' } },
    '&[open] > summary': { marginBottom: 2 },
  }),
  shotWaiting: css.class({ display: 'block' }),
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
  // One line on a phone, the words cut before Refresh, so the results start higher.
  indexNote: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    color: 'fg-muted',
    fontSize: 'sm',
    phone: { flexWrap: 'nowrap', '& > span': { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
  }),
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

/**
 * Each plugin's colour, the Agents directory's six identity tints (DSH's `AgentGlyph`): `tint` is the surface, `solid`
 * the square its glyph sits on. The theme sets both, so a dark page lifts them.
 */
const tones = [
  { tint: css.class({ backgroundColor: 'agent-1-subtle', color: 'agent-1' }), solid: css.class({ backgroundColor: 'agent-1', color: 'fg-inverse' }) },
  { tint: css.class({ backgroundColor: 'agent-2-subtle', color: 'agent-2' }), solid: css.class({ backgroundColor: 'agent-2', color: 'fg-inverse' }) },
  { tint: css.class({ backgroundColor: 'agent-3-subtle', color: 'agent-3' }), solid: css.class({ backgroundColor: 'agent-3', color: 'fg-inverse' }) },
  { tint: css.class({ backgroundColor: 'agent-4-subtle', color: 'agent-4' }), solid: css.class({ backgroundColor: 'agent-4', color: 'fg-inverse' }) },
  { tint: css.class({ backgroundColor: 'agent-5-subtle', color: 'agent-5' }), solid: css.class({ backgroundColor: 'agent-5', color: 'fg-inverse' }) },
  { tint: css.class({ backgroundColor: 'agent-6-subtle', color: 'agent-6' }), solid: css.class({ backgroundColor: 'agent-6', color: 'fg-inverse' }) },
] as const

/** A stable hash of the plugin's id: it keeps one colour on every card, row and page. */
const toneOf = (entry: MarketEntry) =>
  tones[[...entry.id].reduce((hash, char) => (hash * 31 + (char.codePointAt(0) ?? 0)) % 9_973, 7) % tones.length] ?? tones[0]

/** The glyph a plugin with no icon of its own wears: its first category's, else a package. */
const categoryIcons = {
  ui: 'panel',
  agents: 'bot',
  collaboration: 'users',
  vcs: 'branch',
  remote: 'globe',
  observability: 'activity',
  security: 'shield',
  storage: 'archive',
  integrations: 'link',
  experimental: 'flask',
} as const satisfies Record<PluginTag, keyof typeof iconMasks>

const glyphOf = (entry: MarketEntry): keyof typeof iconMasks => {
  if (entry.icon !== null && isMask(entry.icon)) return entry.icon
  const tag = entry.tags[0]
  return tag === undefined ? 'package' : categoryIcons[tag]
}

const glyph = (h: Html.H<DiscoverMessage>, entry: MarketEntry) => h.span.attr('data-plugin-glyph', glyphOf(entry)).class(iconMasks[glyphOf(entry)])

/**
 * A row's or a page's picture (owner round 38 item 7, r69): the card's screenshot once read, the empty frame while it
 * is read, and the plugin's glyph on its tint when it has none. One 16:9 shape, so the rows' names line up.
 */
const pluginTile = (h: Html.H<DiscoverMessage>, entry: MarketEntry, options: { readonly size: 'row' | 'hero'; readonly shots: DiscoverModel['shots'] }) => {
  // A page leads with its icon, as the App Store's product page: its screenshots are the strip below it.
  const file = options.size === 'hero' ? null : thumbOf(entry)
  const src = file === null ? null : (options.shots[file]?.src ?? null)
  const failed = file !== null && (options.shots[file]?.error ?? '') !== ''
  const tinted = file === null || failed
  return h.span
    .attr('aria-hidden', 'true')
    .attr('data-plugin-tile', entry.id)
    .attr('data-thumb', tinted ? undefined : file)
    .class(
      `${styles.tile} ${options.size === 'hero' ? styles.tileHero : styles.tileRow} ${tinted ? `${styles.tileTinted} ${toneOf(entry).tint}` : `${styles.muted} ${styles.tileEdge}`}`,
    )
    .children(src !== null ? h.img.class(styles.tileImage).attr('src', src).attr('alt', '').attr('loading', 'lazy') : tinted ? glyph(h, entry) : null)
}

const stateWord = (entry: MarketEntry): string => {
  switch (entry.status) {
    case 'enabled':
      return 'Enabled'
    case 'failed':
      return 'Failed'
    case 'pending':
      return 'Loading'
    case 'settings-only':
    case 'disabled':
      return 'Disabled'
    case 'available':
      return 'Not installed'
  }
}

/** The switch on a card or a page: nothing for a core plugin, which cannot be disabled. */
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
  const label = options.pending ? (enable ? 'Enabling…' : 'Disabling…') : enable ? 'Enable' : 'Disable'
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

/** The screenshot a card leads with: the first desktop one, since a phone capture cropped to a wide frame shows a sliver. */
const thumbOf = (entry: MarketEntry): string | null => entry.screenshots.find(pair => !/phone/iu.test(pair.desktop))?.desktop ?? null

/** A screenshot asked for and not answered yet. */
const loading = (shot: typeof Shot.Type | undefined) => shot !== undefined && shot.src === null && shot.error === ''

const thumbView = (h: Html.H<DiscoverMessage>, entry: MarketEntry, model: DiscoverModel) => {
  const file = thumbOf(entry)
  const src = file === null ? null : (model.shots[file]?.src ?? null)
  return h.div
    .class(`${styles.thumb} ${model.size === 'large' ? '' : styles.thumbStrip} ${styles.muted}`)
    .attr('data-thumb', file ?? '')
    .attr('aria-hidden', 'true')
    .children(
      src === null
        ? null
        : h.img
            .class(`${styles.thumbImage} ${model.size === 'large' ? styles.thumbZoomLarge : styles.thumbZoom}`)
            .attr('src', src)
            .attr('alt', '')
            .attr('loading', 'lazy'),
    )
}

/** No screenshot to lead with: none declared, or the one declared could not be read. */
const pictureless = (entry: MarketEntry, shots: DiscoverModel['shots']) => {
  const file = thumbOf(entry)
  return file === null || (shots[file]?.error ?? '') !== ''
}

const cardTitle = (h: Html.H<DiscoverMessage>, entry: MarketEntry) =>
  h.button
    .attr('type', 'button')
    .attr('id', `discover-open-${entry.id}`)
    .attr('data-card-title', '')
    .class(styles.open)
    .on('click', DiscoverMessage.Selected({ id: entry.id }))
    .children(h.span.class(styles.openText).children(entry.name))

/** The badges under a card's pitch; a small card keeps the state and the signature, the switch beside them. */
const cardMeta = (h: Html.H<DiscoverMessage>, entry: MarketEntry, options: { readonly full: boolean }) => [
  entry.core ? null : h.span.class(isOn(entry) ? panelClasses.chipSuccess : panelClasses.chip).children(stateWord(entry)),
  signatureBadge(h, entry),
  !options.full || entry.features.length === 0 ? null : h.span.children(`${entry.features.length} ${entry.features.length === 1 ? 'feature' : 'features'}`),
  !options.full || entry.tags[0] === undefined ? null : h.span.children(pluginTagTitles[entry.tags[0]]),
]

const glyphTile = (h: Html.H<DiscoverMessage>, entry: MarketEntry, size: string) =>
  h.span
    .attr('aria-hidden', 'true')
    .attr('data-plugin-tile', entry.id)
    .class(`${styles.glyphTile} ${size} ${toneOf(entry).solid}`)
    .children(glyph(h, entry))

const cardView = (h: Html.H<DiscoverMessage>, entry: MarketEntry, model: DiscoverModel) => {
  const pending = model.pending === entry.id
  const pitch = (long: boolean) =>
    h.p.class(`${styles.pitch} ${long ? styles.pitchLong : styles.pitchShort}`).children(InlineMarkdown(h, entry.pitch ?? entry.description))
  const body = () => {
    // Small is VS Code's Marketplace tile: the glyph square beside the name, the state and the switch on one line.
    if (model.size === 'small')
      return [
        h.div
          .class(`${styles.cardBody} ${styles.cardBodySmall}`)
          .children(
            h.div.class(styles.cardHead).children(glyphTile(h, entry, styles.glyphSmall), cardTitle(h, entry)),
            pitch(false),
            h.div
              .class(styles.meta)
              .children(...cardMeta(h, entry, { full: false }), h.span.class(styles.metaEnd).children(switchButton(h, entry, { pending, page: false }))),
          ),
      ]
    if (pictureless(entry, model.shots))
      return [
        h.div
          .class(`${styles.cardBody} ${styles.cardBodySmall}`)
          .attr('data-compact', '')
          .children(
            h.div
              .class(styles.cardHead)
              .children(glyphTile(h, entry, styles.glyphCompact), cardTitle(h, entry), switchButton(h, entry, { pending, page: false })),
            pitch(true),
            h.div.class(`${styles.meta} ${styles.metaFoot}`).children(...cardMeta(h, entry, { full: true })),
          ),
      ]
    return [
      thumbView(h, entry, model),
      h.div
        .class(styles.cardBody)
        .children(
          h.div.class(styles.cardHead).children(cardTitle(h, entry), switchButton(h, entry, { pending, page: false })),
          pitch(false),
          h.div.class(styles.meta).children(...cardMeta(h, entry, { full: true })),
        ),
    ]
  }
  return h.li
    .key(entry.id)
    .class(`${styles.card} ${styles.relative} ${styles.cardFocus}`)
    .attr('data-plugin', entry.id)
    .attr('data-state', entry.status)
    .children(...body())
}

/** VS Code's Extensions list: the picture, the name and one line of pitch, the badges, the switch; the row opens the page. */
const rowView = (h: Html.H<DiscoverMessage>, entry: MarketEntry, model: DiscoverModel) =>
  h.li
    .key(entry.id)
    .class(`${panelClasses.row} ${styles.row} ${styles.rowSwitch}`)
    .attr('data-plugin', entry.id)
    .attr('data-state', entry.status)
    .children(
      pluginTile(h, entry, { size: 'row', shots: model.shots }),
      h.div.class(panelClasses.rowMain).children(
        h.button
          .attr('type', 'button')
          .attr('id', `discover-open-${entry.id}`)
          .attr('data-card-title', '')
          .class(styles.open)
          .on('click', DiscoverMessage.Selected({ id: entry.id }))
          .children(h.span.class(styles.openText).children(entry.name)),
        h.p.class(styles.rowPitch).children(InlineMarkdown(h, entry.pitch ?? entry.description)),
      ),
      h.div
        .class(`${styles.meta} ${styles.rowMeta}`)
        .children(
          entry.core ? null : h.span.class(isOn(entry) ? panelClasses.chipSuccess : panelClasses.chip).children(stateWord(entry)),
          signatureBadge(h, entry),
          entry.tags[0] === undefined ? null : h.span.children(pluginTagTitles[entry.tags[0]]),
        ),
      switchButton(h, entry, { pending: model.pending === entry.id, page: false }),
    )

const stateGroups = [
  { key: 'on', title: 'Enabled' },
  { key: 'off', title: 'Disabled' },
  { key: 'available', title: 'Not installed' },
] as const

/** The groups the plugins fall in: one unnamed group, their first category (in the catalog's order), or their state. */
const groupsOf = (model: DiscoverModel, visible: ReadonlyArray<MarketEntry>) => {
  if (model.group === 'state') return stateGroups.map(group => ({ ...group, entries: visible.filter(entry => stateMatches(group.key, entry)) }))
  if (model.group === 'none') return [{ key: '', title: '', entries: visible }]
  const order: ReadonlyArray<string> = PluginTag.literals
  const rank = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length)
  return [...new Set(visible.map(entry => entry.tags[0] ?? 'other'))]
    .toSorted((left, right) => rank(left) - rank(right))
    .map(key => ({ key, title: facetTitle(key) === key ? 'Other' : facetTitle(key), entries: visible.filter(entry => (entry.tags[0] ?? 'other') === key) }))
}

const gridSizes = { small: styles.gridSmall, medium: styles.gridMedium, large: styles.gridLarge } satisfies Record<CardSize, string>

const sizeOf = (value: string): CardSize => (value === 'small' || value === 'large' ? value : 'medium')

/** The plugins as cards or rows, under a title per group when they are grouped. */
const pluginsView = (h: Html.H<DiscoverMessage>, model: DiscoverModel, visible: ReadonlyArray<MarketEntry>) => {
  const items = (entries: ReadonlyArray<MarketEntry>) =>
    model.layout === 'list'
      ? h.ul.class(panelClasses.list).children(...entries.map(entry => rowView(h, entry, model)))
      : h.ul
          .attr('data-size', model.size)
          .class(`${styles.grid} ${gridSizes[model.size]}`)
          .children(...entries.map(entry => cardView(h, entry, model)))
  return h.div
    .attr('id', 'discover-plugins')
    .attr('data-layout', model.layout)
    .class(styles.groups)
    .children(
      ...groupsOf(model, visible)
        .filter(group => group.entries.length > 0)
        .map(group =>
          group.key === ''
            ? items(group.entries)
            : h.section
                .key(group.key)
                .attr('data-group', group.key)
                .attr('aria-label', group.title)
                .class(panelClasses.section)
                .children(
                  h.h3.class(styles.groupTitle).children(group.title, h.span.class(styles.tagCount).children(String(group.entries.length))),
                  items(group.entries),
                ),
        ),
    )
}

/**
 * A badge a card wears, as a filter beside the categories (owner round 34 item 3): Core, and the public catalog's
 * signature verdicts. The URL's `discoverTag` holds a category or one of these.
 */
const badgeFacets = [
  { key: 'core', title: 'Core', matches: (entry: MarketEntry) => entry.core },
  { key: 'verified', title: 'Verified', matches: (entry: MarketEntry) => entry.signature === 'verified' },
  { key: 'unsigned', title: 'Unsigned', matches: (entry: MarketEntry) => entry.signature === 'unsigned' },
  { key: 'mismatch', title: 'Signature mismatch', matches: (entry: MarketEntry) => entry.signature === 'mismatch' },
] as const

const isPluginTag = Schema.is(PluginTag)

/** The facet a chip names, as words: a category's title or a badge's. */
const facetTitle = (facet: string): string => (isPluginTag(facet) ? pluginTagTitles[facet] : (badgeFacets.find(badge => badge.key === facet)?.title ?? facet))

const facetMatches = (facet: string, entry: MarketEntry) => {
  if (facet === '') return true
  const badge = badgeFacets.find(each => each.key === facet)
  return badge === undefined ? entry.tags.some(tag => tag === facet) : badge.matches(entry)
}

const tagChip = (h: Html.H<DiscoverMessage>, options: { readonly facet: string; readonly title: string; readonly count: number; readonly picked: string }) =>
  h.button
    .key(options.facet === '' ? '(all)' : options.facet)
    .attr('type', 'button')
    .attr('data-tag', options.facet)
    .attr('data-empty', options.count === 0 ? '' : undefined)
    .attr('aria-pressed', String(options.picked === options.facet))
    .class(`${styles.tag} ${styles.tagEmpty}`)
    .on('click', DiscoverMessage.TagPicked({ tag: options.picked === options.facet && options.facet !== '' ? '' : options.facet }))
    .children(options.title, h.span.class(styles.tagCount).attr('data-tag-count', '').children(String(options.count)))

/**
 * The categories bar, then the badges: one picked at a time (Raycast's store categories). The chips keep the order of
 * the whole catalog, so they never jump, and each count follows the search and the state (Steam's and Algolia's facets):
 * Collaboration says how many disabled plugins it holds once Disabled is picked.
 */
const tagBar = (h: Html.H<DiscoverMessage>, model: DiscoverModel, place: { readonly id: string; readonly className: string }) => {
  const narrowed = model.entries.filter(entry => stateMatches(model.state, entry) && matchesMarketQuery(entry, model.query))
  const totals = new Map<PluginTag, number>()
  for (const entry of model.entries) for (const tag of entry.tags) totals.set(tag, (totals.get(tag) ?? 0) + 1)
  const tags = [...totals.entries()].sort((left, right) => right[1] - left[1]).map(([tag]) => tag)
  const badges = badgeFacets.filter(badge => model.entries.some(badge.matches))
  const countOf = (facet: string) => narrowed.filter(entry => facetMatches(facet, entry)).length
  return h.div
    .attr('role', 'group')
    .attr('aria-label', 'Category')
    .attr('id', place.id)
    .class(place.className)
    .children(
      tagChip(h, { facet: '', title: 'All', count: narrowed.length, picked: model.tag }),
      ...tags.map(tag => tagChip(h, { facet: tag, title: pluginTagTitles[tag], count: countOf(tag), picked: model.tag })),
      badges.length === 0 ? null : h.span.key('(rule)').attr('aria-hidden', 'true').class(styles.tagRule),
      ...badges.map(badge => tagChip(h, { facet: badge.key, title: badge.title, count: countOf(badge.key), picked: model.tag })),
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
  model.entries.filter(entry => facetMatches(model.tag, entry) && stateMatches(model.state, entry) && matchesMarketQuery(entry, model.query))

/** How many plugins each state holds under the search and the category: the segment says it (owner round 34 item 2). */
const stateCounts = (model: DiscoverModel) => {
  const narrowed = model.entries.filter(entry => facetMatches(model.tag, entry) && matchesMarketQuery(entry, model.query))
  const count = (state: DiscoverModel['state']) => narrowed.filter(entry => stateMatches(state, entry)).length
  return { all: narrowed.length, on: count('on'), off: count('off'), available: count('available') }
}

/** The state segment, with each state's count: in the toolbar on a desktop, in Display on a phone. */
const stateSegment = (h: Html.H<DiscoverMessage>, model: DiscoverModel) => {
  const counts = stateCounts(model)
  return PanelParts.segmented(h, {
    label: 'State',
    value: model.state,
    marker: 'data-discover-state',
    options: [
      { value: 'all', label: `All ${counts.all}` },
      { value: 'on', label: `Enabled ${counts.on}` },
      { value: 'off', label: `Disabled ${counts.off}` },
      ...(model.state === 'available' || model.entries.some(entry => entry.status === 'available')
        ? [{ value: 'available', label: `Not installed ${counts.available}` }]
        : []),
    ],
    onPick: state => DiscoverMessage.StatePicked({ state }),
  })
}

const displayRow = (h: Html.H<DiscoverMessage>, label: string, control: View.Input<DiscoverMessage>) =>
  h.div.class(styles.displayRow).children(h.span.class(styles.displayLabel).children(label), control)

/**
 * Linear's Display: the view, the card size and the grouping in one menu under one button, so the toolbar is the
 * search and the state. On a phone the state and the categories move in too, and the results start above the fold.
 */
const displayMenu = (h: Html.H<DiscoverMessage>, model: DiscoverModel) =>
  h.div
    .key('discover-display')
    .attr('id', 'discover-display')
    .attr('role', 'dialog')
    .attr('aria-label', 'Display options')
    .class(styles.displayMenu)
    .children(
      displayRow(
        h,
        'View',
        PanelParts.segmented(h, {
          label: 'Layout',
          value: model.layout,
          marker: 'data-discover-layout',
          options: [
            { value: 'grid', label: 'Grid' },
            { value: 'list', label: 'List' },
          ],
          onPick: layout => DiscoverMessage.LayoutPicked({ layout }),
        }),
      ),
      // Notion's gallery Card size, under the layout it sizes; a list has one size.
      model.layout === 'grid'
        ? displayRow(
            h,
            'Card size',
            PanelParts.segmented(h, {
              label: 'Card size',
              value: model.size,
              marker: 'data-discover-size',
              options: [
                { value: 'small', label: 'Small' },
                { value: 'medium', label: 'Medium' },
                { value: 'large', label: 'Large' },
              ],
              onPick: size => DiscoverMessage.SizePicked({ size }),
            }),
          )
        : null,
      displayRow(
        h,
        'Grouping',
        SelectField(h, {
          key: 'discover-group',
          props: {
            id: 'discover-group',
            label: 'Group by',
            value: model.group,
            options: [
              { value: 'none', label: 'No groups' },
              { value: 'category', label: 'By category' },
              { value: 'state', label: 'By state' },
            ],
          },
          onEmit: { Changed: ({ value }) => DiscoverMessage.GroupPicked({ group: value }) },
        }),
      ),
      h.div
        .class(styles.phoneOnly)
        .children(h.div.class(styles.menuTags).children(stateSegment(h, model), tagBar(h, model, { id: 'discover-display-tags', className: styles.menuTags }))),
    )

/** Something Display narrows that the phone's toolbar does not show: a dot on the button says so. */
const filtered = (model: DiscoverModel) => model.state !== 'all' || model.tag !== ''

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
      h.div.class(styles.wideOnly).children(stateSegment(h, model)),
      // Escape closes the menu from its button or from inside it (K5: focus stays where it was).
      h.div
        .class(styles.displayAnchor)
        .on('keydown', ({ key }: Html.KeyPayload) => (key === 'Escape' && model.display ? DiscoverMessage.DisplayClosed() : undefined))
        .children(
          h.button
            .attr('type', 'button')
            .attr('id', 'discover-display-toggle')
            .attr('aria-expanded', String(model.display))
            .attr('aria-controls', 'discover-display')
            .attr('aria-label', 'Display')
            .class(`${buttonClasses.secondarySm} ${styles.displayButton}`)
            .on('click', DiscoverMessage.DisplayToggled())
            .children(
              h.span.class(iconMasks.filter).attr('aria-hidden', 'true'),
              h.span.class(styles.wideOnly).children('Display'),
              filtered(model) ? h.span.class(`${styles.displayDot} ${styles.phoneOnly}`).attr('data-display-filtered', '') : null,
            ),
          model.display ? displayMenu(h, model) : null,
        ),
    ),
    indexNote(h, model.index),
    h.div.class(styles.wideOnly).children(tagBar(h, model, { id: 'discover-tags', className: styles.tags })),
    visible.length === 0
      ? PanelParts.empty(h, {
          title:
            model.query === ''
              ? `No ${model.state === 'off' ? 'disabled ' : model.state === 'on' ? 'enabled ' : ''}plugin in ${model.tag === '' ? 'this view' : facetTitle(model.tag)}`
              : `No plugin matches “${model.query}”`,
          action: { label: 'Clear filters', onPress: DiscoverMessage.TagPicked({ tag: '' }) },
          marker: 'data-discover-empty',
        })
      : pluginsView(h, model, visible),
  ]
}

const shotName = (file: string) => file.split('/').at(-1) ?? file

/** One screenshot in the page's strip: a press opens it full screen, like the App Store's and Steam's media strips. */
const shotView = (
  h: Html.H<DiscoverMessage>,
  options: { readonly entry: MarketEntry; readonly file: string; readonly index: number; readonly shot: typeof Shot.Type | undefined },
) =>
  h.li
    .key(options.file)
    .class(/phone/iu.test(options.file) ? `${styles.shot} ${styles.shotPhone}` : styles.shot)
    .children(
      // Still being read: the frame alone, quiet (the App Store's empty media slot), never a sentence in a grey box.
      options.shot?.src === null || options.shot?.src === undefined
        ? h.div
            .class(`${styles.shotFrame} ${styles.shotWaiting}`)
            .attr('data-shot', options.file)
            .attr('aria-busy', 'true')
            .children(h.span.class(srOnly).children(`Loading ${shotName(options.file)}`))
        : h.button
            .attr('type', 'button')
            .attr('data-shot-open', options.file)
            .attr('aria-label', `Open ${options.entry.name}: ${shotName(options.file)} full screen`)
            .class(styles.shotButton)
            .on('click', DiscoverMessage.ShotOpened({ index: options.index }))
            .children(
              h.img
                .class(styles.shotFrame)
                .attr('data-shot', options.file)
                .attr('alt', `${options.entry.name}: ${shotName(options.file)}`)
                .attr('src', options.shot.src),
            ),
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
  const key = settingOf(steps.find(step => step.status === 'todo'))
  return h.section
    .attr('id', 'discover-steps')
    .class(panelClasses.section)
    .children(
      h.h3.class(panelClasses.sectionTitle).children('Setup'),
      render(h, CatalogView.guidedSteps(DiscoverSteps.guided(steps))),
      key === null
        ? null
        : h.button
            .attr('type', 'button')
            .attr('id', 'discover-set-up')
            .attr('data-setting', key)
            .class(`${buttonClasses.primarySm} ${styles.setUp}`)
            .on('click', DiscoverMessage.SetUpPressed({ key }))
            .children(`Set up ${key}…`),
    )
}

const SettingWrite = Schema.Struct({ key: Schema.NonEmptyString })

/** The setting a step's action writes (`config.set`), which Set up… opens Settings on; null for any other action. */
const settingOf = (step: OnboardingStepStatus | undefined): string | null =>
  step?.action?.operation === 'config.set'
    ? Option.getOrNull(Option.map(Schema.decodeUnknownOption(SettingWrite)(step.action.input), write => write.key))
    : null

/** A badge or a category on the page: a press filters the grid by it (Steam's tags are links into the store). */
const facetButton = (h: Html.H<DiscoverMessage>, facet: string, label: string) =>
  h.button
    .key(facet)
    .attr('type', 'button')
    .attr('data-facet', facet)
    .attr('aria-label', `Show every ${label} plugin`)
    .class(styles.facetButton)
    .on('click', DiscoverMessage.FacetOpened({ facet }))
    .children(label)

/** The long parts, folded under the summary (the App Store's Information section): what it adds, each feature, use cases. */
const technicalView = (h: Html.H<DiscoverMessage>, entry: MarketEntry, anatomy: PluginAnatomy | null) =>
  anatomy === null && entry.features.length === 0 && entry.useCases.length === 0
    ? null
    : h.details
        .attr('id', 'discover-technical')
        .class(styles.technical)
        .children(
          h.summary.children('Technical details'),
          anatomy === null ? null : addsView(h, anatomy),
          entry.features.length === 0
            ? null
            : h.section
                .attr('id', 'discover-feature-details')
                .class(panelClasses.section)
                .children(
                  h.h3.class(panelClasses.sectionTitle).children('Features in detail'),
                  h.ul.class(styles.features).children(
                    ...entry.features.map(feature =>
                      h.li
                        .key(feature.id)
                        .class(styles.feature)
                        .children(
                          h.p.class(styles.featureTitle).children(InlineMarkdown(h, feature.title)),
                          h.p.class(panelClasses.note).children(InlineMarkdown(h, feature.summary)),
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
                  h.ol.class(panelClasses.note).children(...entry.useCases.map(text => h.li.key(text).children(InlineMarkdown(h, text)))),
                ),
        )

/**
 * A plugin's page, after the App Store's product page: the name, its state and the switch; one summary; the screenshot
 * strip, each opening full screen; the key features as short bullets; the setup; then the long parts folded.
 */
const detailView = (h: Html.H<DiscoverMessage>, entry: MarketEntry, model: DiscoverModel) => {
  const anatomy = model.anatomy?.id === entry.id ? model.anatomy : null
  const impact = model.impact?.id === entry.id ? model.impact : null
  const goesWith = impact === null ? [] : [...impact.turnsOff, ...impact.degrades]
  const files = stripShots(entry, model.shots)
  return h.section
    .attr('id', 'discover-detail')
    .attr('data-view', 'detail')
    .attr('data-plugin', entry.id)
    .class(styles.detail)
    .children(
      h.div.class(styles.hero).children(
        pluginTile(h, entry, { size: 'hero', shots: {} }),
        h.div.class(styles.cardMain).children(
          h.h2.class(styles.heroTitle).children(entry.name),
          h.div.class(styles.meta).children(
            entry.core
              ? facetButton(h, 'core', 'Core')
              : h.span
                  .class(isOn(entry) ? panelClasses.chipSuccess : panelClasses.chip)
                  .attr('data-state', entry.status)
                  .children(stateWord(entry)),
            signatureBadge(h, entry),
            entry.version === null ? null : h.span.children(`v${entry.version}`),
            h.span.children(entry.kind === 'builtin' ? 'Built in' : entry.source),
            ...entry.tags.map(tag => facetButton(h, tag, pluginTagTitles[tag])),
          ),
        ),
        h.div.class(styles.heroActions).children(switchButton(h, entry, { pending: model.pending === entry.id, page: true })),
      ),
      h.p
        .attr('id', 'discover-summary')
        .class(styles.summary)
        .children(InlineMarkdown(h, entry.pitch ?? entry.description)),
      goesWith.length === 0
        ? null
        : h.p
            .attr('id', 'discover-impact')
            .class(styles.impact)
            .children(
              impact === null || impact.turnsOff.length === 0 ? '' : `Disabling it also disables ${impact.turnsOff.join(', ')}. `,
              impact === null || impact.degrades.length === 0 ? '' : `${impact.degrades.join(', ')} lose${impact.degrades.length === 1 ? 's' : ''} a feature.`,
            ),
      files.length === 0
        ? null
        : h.ul
            .attr('id', 'discover-shots')
            .attr('aria-label', 'Screenshots')
            .class(styles.strip)
            .children(...files.map((file, index) => shotView(h, { entry, file, index, shot: model.shots[file] }))),
      entry.features.length === 0
        ? null
        : h.section
            .attr('id', 'discover-features')
            .class(panelClasses.section)
            .children(
              h.h3.class(panelClasses.sectionTitle).children('Key features'),
              h.ul
                .class(styles.keyFeatures)
                .children(...entry.features.map(feature => h.li.key(feature.id).attr('data-feature', feature.id).children(InlineMarkdown(h, feature.title)))),
            ),
      stepsView(h, DiscoverSteps.of(model.steps, entry.id), model),
      technicalView(h, entry, anatomy),
      model.detailError === '' ? null : h.p.attrs({ id: 'discover-detail-error', role: 'alert' }).class(panelClasses.note).children(model.detailError),
      model.gallery === null || files.length === 0
        ? null
        : DiscoverGallery(h, {
            key: 'discover-gallery',
            props: {
              images: files.map(file => ({ uri: file, name: shotName(file), src: model.shots[file]?.src ?? '', place: null })),
              index: Math.min(model.gallery, files.length - 1),
              menu: null,
            },
            onEmit: event => {
              switch (event._tag) {
                case 'Closed':
                  return DiscoverMessage.GalleryClosed()
                case 'Stepped':
                  return DiscoverMessage.GalleryStepped({ delta: event.delta })
                default:
                  return undefined
              }
            },
          }),
    )
}

/** The screenshots a plugin's page shows, in its strip's order: each pair's desktop shot, then its phone one. */
const pageShots = (entry: MarketEntry) =>
  entry.screenshots.slice(0, shownPairs).flatMap(pair => (pair.phone === null ? [pair.desktop] : [pair.desktop, pair.phone]))

/** The strip as drawn: a screenshot the server could not read leaves it, so no tile says an error or waits forever. */
const stripShots = (entry: MarketEntry, shots: DiscoverModel['shots']) => pageShots(entry).filter(file => (shots[file]?.error ?? '') === '')

const backButton = (h: Html.H<DiscoverMessage>) =>
  h.button
    .key('discover-back')
    .attr('type', 'button')
    .attr('id', 'discover-back')
    .attr('aria-label', 'All plugins')
    .attr('data-tip', 'All plugins')
    .class(buttonClasses.icon)
    .on('click', DiscoverMessage.Closed())
    .children(h.span.class(iconMasks.arrowLeft).attr('aria-hidden', 'true'))

/** Opening a plugin's page reads what it adds, what disabling it would take, and the screenshots not read yet. */
const openReads = (entry: MarketEntry | undefined, shots: DiscoverModel['shots']) =>
  entry === undefined
    ? []
    : [
        ...(entry.kind === 'index' ? [] : [LoadAnatomy.make({ id: entry.id })]),
        ...(isOn(entry) ? [LoadImpact.make({ id: entry.id })] : []),
        ...pageShots(entry)
          .filter(file => shots[file] === undefined)
          .map(file => LoadShot.make({ id: entry.id, file })),
      ]

/** How many screenshots the grid reads at once: the cards fill in as each answers, the connection never queues dozens. */
const thumbsInFlight = 6

/**
 * The card screenshots the grid still has to read, in its order, as many as leave `thumbsInFlight` reads under way;
 * each answer asks for the next ones, so the whole grid fills in without a read per card at once.
 */
const thumbReads = (model: DiscoverModel) => {
  if (!model.loaded || model.selected !== null || (model.layout === 'grid' && model.size === 'small')) return []
  const busy = Object.values(model.shots).filter(loading).length
  return visibleOf(model)
    .flatMap(entry => {
      const file = thumbOf(entry)
      return file === null || model.shots[file] !== undefined ? [] : [{ id: entry.id, file }]
    })
    .slice(0, Math.max(0, thumbsInFlight - busy))
}

const withThumbs = <R, L>($: Component.Step<DiscoverModel, DiscoverMessage, typeof IslandEvents.Type, R, L>) => {
  const due = thumbReads($.model)
  if (due.length === 0) return $
  const asked = Object.fromEntries(due.map(read => [read.file, { src: null, error: '' }]))
  return $.evolve({ shots: { ...$.model.shots, ...asked } }).run(...due.map(read => LoadShot.make(read)))
}

/** The write's toast, in the window's corner: what happened, what it added, and Undo. */
const toastView = (h: Html.H<DiscoverMessage>, toast: DiscoverModel['toast']) =>
  toast === null
    ? null
    : h.div
        .attr('id', 'discover-toast')
        .attr('role', 'status')
        .class(toastClasses.toast)
        .children(
          h.span
            .class(toastClasses.message)
            .children(h.strong.children(toast.text), toast.adds === '' ? null : h.span.class(styles.toastAdds).children(toast.adds)),
          toast.undo === null
            ? null
            : h.button
                .attr('type', 'button')
                .attr('data-toast-undo', toast.plugin)
                .class(buttonClasses.ghostSm)
                .on('click', DiscoverMessage.Toggle({ id: toast.plugin, enable: toast.undo, undo: true }))
                .children('Undo'),
        )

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

/** Whether the catalog shows a switched plugin in the state the switch asked for. */
const reached = (entry: MarketEntry | undefined, settling: NonNullable<DiscoverModel['settling']>) => {
  if (entry === undefined) return false
  if (settling.installed) return entry.kind !== 'index'
  return settling.enable ? isOn(entry) : !isOn(entry) && entry.status !== 'pending'
}

/**
 * A catalog read while a switch settles: the plugin in its new state ends it with the toast; a plugin still in its old
 * state is read again, `confirmReads` times; one that never gets there, or failed to load, says so and how to find out why.
 */
const settled = <R, L>($: Component.Step<DiscoverModel, DiscoverMessage, typeof IslandEvents.Type, R, L>) => {
  const settling = $.model.settling
  if (settling === null) return $
  const entry = $.model.entries.find(each => each.id === settling.id)
  const name = entry?.name ?? settling.id
  if (reached(entry, settling)) {
    const toastId = $.model.toastSeq + 1
    const next = $.evolve({
      pending: null,
      settling: null,
      toastSeq: toastId,
      toast: {
        id: toastId,
        plugin: settling.id,
        text: `${name} ${settling.installed ? 'installed' : settling.enable ? 'enabled' : 'disabled'}`,
        adds: settling.adds.length === 0 ? '' : `Adds ${settling.adds.join(', ')}`,
        undo: settling.undo || settling.installed ? null : !settling.enable,
      },
    }).run(ExpireToast.make({ id: toastId }))
    return settling.id === $.model.selected ? next.run(LoadImpact.make({ id: settling.id })) : next
  }
  if (entry?.status !== 'failed' && settling.reads < confirmReads)
    return $.evolve({ settling: { ...settling, reads: settling.reads + 1 } }).run(ConfirmCatalog.make({ attempt: settling.reads + 1 }))
  const verb = settling.installed ? 'install' : settling.enable ? 'enable' : 'disable'
  const state = entry?.status === 'failed' ? 'it failed to load' : `it is still ${entry === undefined ? 'missing' : stateWord(entry).toLowerCase()}`
  return $.evolve({
    pending: null,
    settling: null,
    notice: { tone: 'error', message: `${name} did not ${verb}: ${state}. Open Settings › Plugins to see why.` },
  })
}

const DiscoverDef = Html.component({ name: 'Discover', model: DiscoverModel, message: DiscoverMessage, events })

const stateOf = (value: string): DiscoverModel['state'] => (value === 'on' || value === 'off' || value === 'available' ? value : 'all')

const groupOf = (value: string): DiscoverModel['group'] => (value === 'category' || value === 'state' ? value : 'none')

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
      layout: PageUrl.read().discoverView,
      group: PageUrl.read().discoverGroup,
      size: 'medium',
      display: false,
      index: null,
      grant: null,
      selected: PageUrl.read().discover === '' ? null : PageUrl.read().discover,
      anatomy: null,
      impact: null,
      detailError: '',
      shots: {},
      gallery: null,
      pending: null,
      settling: null,
      notice: null,
      toast: null,
      toastSeq: 0,
    }).run(
      LoadCatalog.make({ refresh: false }),
      LoadSteps.make(),
      discoverUrl.load(values => DiscoverMessage.SizeByUrl(values)),
    ),
  update: {
    CatalogLoaded: ($, { entries, catalog, select }) => {
      const first = !$.model.loaded
      // A link's own plugin wins; the plugin the panel was opened on is shown when the link names none.
      const selected = $.model.selected ?? (first && select !== undefined && entries.some(entry => entry.id === select) ? select : null)
      const next = settled(withThumbs($.evolve({ entries, loaded: true, error: '', index: catalog ?? null, selected })))
      return first && selected !== null
        ? next.run(
            ...openReads(
              entries.find(entry => entry.id === selected),
              $.model.shots,
            ),
          )
        : next
    },
    CatalogFailed: ($, { message }) => $.evolve({ loaded: true, error: message, pending: null, settling: null }),
    Retried: $ => $.evolve({ loaded: false, error: '' }).run(LoadCatalog.make({ refresh: false })),
    Refreshed: $ => $.run(LoadCatalog.make({ refresh: true })),
    LoadedSteps: ($, { steps }) => $.evolve({ steps, stepsLoaded: true, stepsError: '' }),
    StepsFailed: ($, { message }) => $.evolve({ stepsLoaded: true, stepsError: message }),
    // The search, the category and the state are a link's to share: each keystroke refines the entry it is on.
    Searched: ($, { query }) => {
      PageUrl.write({ discoverQ: query === '' ? null : query })
      return withThumbs($.evolve({ query }))
    },
    // "All" (or Clear filters) starts over: no category, no state, no words.
    TagPicked: ($, { tag }) => {
      if (tag !== '') {
        PageUrl.write({ discoverTag: tag })
        return withThumbs($.evolve({ tag }))
      }
      PageUrl.write({ discoverTag: null, discoverQ: null, discoverState: null })
      return withThumbs($.evolve({ tag, query: '', state: 'all' }))
    },
    StatePicked: ($, { state }) => {
      const picked = stateOf(state)
      PageUrl.write({ discoverState: picked === 'all' ? null : picked })
      return withThumbs($.evolve({ state: picked }))
    },
    LayoutPicked: ($, { layout }) => {
      const picked = layout === 'list' ? 'list' : 'grid'
      PageUrl.write({ discoverView: picked === 'grid' ? null : picked })
      return withThumbs($.evolve({ layout: picked }))
    },
    GroupPicked: ($, { group }) => {
      const picked = groupOf(group)
      PageUrl.write({ discoverGroup: picked === 'none' ? null : picked })
      return $.evolve({ group: picked })
    },
    SizePicked: ($, { size }) => {
      const picked = sizeOf(size)
      return $.evolve({ size: picked }).run(discoverUrl.save({ size: picked }))
    },
    SizeByUrl: ($, { size }) => $.evolve({ size }),
    DisplayToggled: $ => $.evolve({ display: !$.model.display }),
    DisplayClosed: $ => $.evolve({ display: false }),
    Selected: ($, { id }) => {
      PageUrl.write({ discover: id }, 'push')
      toTop()
      return $.evolve({ selected: id, gallery: null, notice: null, anatomy: null, impact: null, detailError: '' }).run(
        ...openReads(
          $.model.entries.find(entry => entry.id === id),
          $.model.shots,
        ),
      )
    },
    Closed: $ => {
      PageUrl.write({ discover: null }, 'push')
      toTop()
      return withThumbs($.evolve({ selected: null, gallery: null, notice: null }))
    },
    OpenedByUrl: ($, { id, query, tag, state, layout, group }) => {
      const filtered = $.evolve({ query, tag, state: stateOf(state), layout: layout === 'list' ? 'list' : 'grid', group: groupOf(group) })
      if (id === ($.model.selected ?? '')) return withThumbs(filtered)
      const next = filtered.evolve({ selected: id === '' ? null : id, gallery: null, notice: null, anatomy: null, impact: null, detailError: '' })
      return id === ''
        ? withThumbs(next)
        : next.run(
            ...openReads(
              $.model.entries.find(entry => entry.id === id),
              $.model.shots,
            ),
          )
    },
    AnatomyLoaded: ($, { id, anatomy }) => (id === $.model.selected ? $.evolve({ anatomy }) : $),
    ImpactLoaded: ($, { id, impact }) => (id === $.model.selected ? $.evolve({ impact }) : $),
    DetailFailed: ($, { id, message }) => (id === $.model.selected ? $.evolve({ detailError: message }) : $),
    ShotLoaded: ($, { file, src }) => withThumbs($.evolve({ shots: { ...$.model.shots, [file]: { src, error: '' } } })),
    ShotFailed: ($, { file, message }) => withThumbs($.evolve({ shots: { ...$.model.shots, [file]: { src: null, error: message } } })),
    Toggle: ($, { id, enable, undo }) =>
      $.model.pending === null ? $.evolve({ pending: id, notice: null, toast: null }).run(Toggle.make({ id, enable, undo: undo ?? false })) : $,
    // Linear's and Gmail's toast: what happened and Undo, never the file and generation the write produced.
    // The write answered; the plugins may still be loading their new generation. The catalog read decides (`settled`).
    Toggled: ($, { id, enable, adds, undo }) => {
      const entry = $.model.entries.find(each => each.id === id)
      const next = $.evolve({
        grant: null,
        settling: { id, enable, installed: entry?.kind === 'index', adds: [...adds], undo, reads: 0 },
      }).run(LoadCatalog.make({ refresh: false }), LoadSteps.make())
      // A plugin turned on that still needs setup opens on its page, where its Setup steps are: never a dead end.
      if (!enable || undo || entry === undefined || entry.onboarding === 0 || id === $.model.selected) return next
      PageUrl.write({ discover: id }, 'push')
      toTop()
      return next.evolve({ selected: id, gallery: null, anatomy: null, impact: null, detailError: '' }).run(...openReads(entry, $.model.shots))
    },
    SetUpPressed: ($, { key }) => $.emit(IslandEvents.RunCommand({ command: 'settings.section', input: { section: 'general', query: key } })),
    ShotOpened: ($, { index }) => $.evolve({ gallery: index }),
    GalleryStepped: ($, { delta }) => {
      const entry = $.model.entries.find(each => each.id === $.model.selected)
      const last = entry === undefined ? 0 : stripShots(entry, $.model.shots).length - 1
      return $.evolve({ gallery: Math.max(0, Math.min(last, ($.model.gallery ?? 0) + delta)) })
    },
    GalleryClosed: $ => $.evolve({ gallery: null }),
    FacetOpened: ($, { facet }) => {
      PageUrl.write({ discover: null, discoverTag: facet, discoverQ: null, discoverState: null }, 'push')
      toTop()
      return withThumbs($.evolve({ selected: null, gallery: null, notice: null, tag: facet, query: '', state: 'all' }))
    },
    ToastExpired: ($, { id }) => ($.model.toast?.id === id ? $.evolve({ toast: null }) : $),
    FailedWrite: ($, { message }) => $.evolve({ pending: null, settling: null, grant: null, notice: { tone: 'error', message } }),
    Install: ($, args) => ($.model.pending === null ? $.evolve({ pending: args.id, grant: null, notice: null }).run(InstallFromIndex.make(args)) : $),
    AskedGrant: ($, grant) => $.evolve({ pending: null, grant }),
    GrantCancelled: $ => $.evolve({ grant: null }),
  },
  subscriptions: () => [
    // The open plugin's page is a place a link can name, so Back and Forward are that choice again. Read once more as it
    // starts: a tab shown again draws this view before the page puts its parameters back, and that word may come first.
    Subscription.make('discoverSize', discoverUrl.changes.pipe(Stream.map(values => DiscoverMessage.SizeByUrl(values)))),
    Subscription.make(
      'discoverUrl',
      Stream.merge(Stream.make(undefined), PageUrl.changes).pipe(
        Stream.map(() => {
          const url = PageUrl.read()
          return DiscoverMessage.OpenedByUrl({
            id: url.discover,
            query: url.discoverQ,
            tag: url.discoverTag,
            state: url.discoverState,
            layout: url.discoverView,
            group: url.discoverGroup,
          })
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
        // A plugin's page keeps its way back on the title row (owner round 38 item 7): no row of its own above the page.
        PanelParts.header(h, {
          title: 'Discover',
          count: model.loaded ? model.entries.length : undefined,
          leading: model.loaded && model.entries.some(entry => entry.id === model.selected) ? [backButton(h)] : [],
        }),
        model.notice === null
          ? null
          : h.div.attr('id', 'discover-notice').children(render(h, CatalogView.notice({ tone: model.notice.tone, message: model.notice.message }))),
        grantView(h, model),
        bodyView(h, model),
        toastView(h, model.toast),
      ),
})

/** Discover on Effect UI: its Commands read and switch through the page's connection, provided by the island. */
export const component = DiscoverNoDeps.pipe(
  Component.provide([
    LoadCatalog.layer,
    LoadSteps.layer,
    LoadAnatomy.layer,
    LoadImpact.layer,
    LoadShot.layer,
    Toggle.layer,
    InstallFromIndex.layer,
    ExpireToast.layer,
    ConfirmCatalog.layer,
  ]),
)
