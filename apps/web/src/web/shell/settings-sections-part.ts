import { Command, Component, Mount, UiSchema, type View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Option, Queue, Schema, Stream } from 'effect'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import { islands } from '../effect-ui/islands.ts'
import { iconMasks, isMask } from '@maocode/web-plugin/icons'
import { type SettingsCategory, SettingsGroups, type SettingsIndex, type SettingsSection } from '../settings-groups.ts'
import { LayoutMessage } from '@maocode/docklayout/ui/model'
import type { PaletteCommand } from '../ui-control/palette-command.ts'
import { PageUrl, SettingsOrigin } from '../url-state.ts'
import { settingsSectionsFacts } from '../views/settings-sections-facts.ts'
import type { ShellRegistry } from './shell-layout.ts'

/**
 * Settings as DSH's settings shell draws it, a part of the Effect UI shell: a left list with the search, the Modified
 * filter and the All / maocode / Plugins switch over sections grouped under headings, beside the shown section. The
 * shell keeps the search, the filters, the focused row and the phone's push, because its commands and the address bar
 * act on them; the list itself is `settings-sections-component.ts`, a child that reads them from its facts channel.
 * While a search or Modified is on, the page shows every matching setting (VS Code's settings search); picking a
 * section from the narrowed list keeps them and scrolls those results to it (VS Code's settings editor).
 *
 * The boundary between the list and the shown section is a splitter, as VS Code's settings editor has one: dragged, or
 * moved with the arrows (Home or a double-click for the default). The shown section's right edge is a handle the same
 * way (owner r70 #4): its content is as wide as the person drags it, and wider by default on a wide pane (VS Code's
 * settings editor grows to 1400 px). Each panel instance keeps both widths, on this device, across reloads.
 */
export const SettingsSectionsModel = Schema.Struct({
  /** Searches section words and every setting's key and description (`configQ`). */
  query: Schema.String,
  /** Only what differs from the defaults (`configOnly`). */
  modified: Schema.Boolean,
  origin: SettingsOrigin,
  /** The section the arrows moved to (`''` follows the shown one): the roving tabindex and the Enter target. */
  focused: Schema.String,
  /** A phone pushed past the list into the shown section's panel; a wide screen always draws both. */
  pushed: Schema.Boolean,
  /** The width each panel instance chose for its section list, by panel id (`SettingsSectionsPart.columns`). */
  listWidths: Schema.Record(Schema.String, Schema.Number),
  /** The width each panel instance chose for the shown section's content, by panel id; none follows the pane. */
  contentWidths: Schema.Record(Schema.String, Schema.Number),
})
export type SettingsSectionsModel = typeof SettingsSectionsModel.Type

export const SettingsSectionsMessage = UiSchema.TaggedEnum({
  Filtered: { value: Schema.String },
  ToggledModified: {},
  ChoseOrigin: { origin: SettingsOrigin },
  /** The address bar moved (Back or Forward): these filters are the ones it names now. */
  UrlState: { query: Schema.String, modified: Schema.Boolean, origin: SettingsOrigin },
  Focused: { value: Schema.String },
  Opened: { value: Schema.String, push: Schema.Boolean },
  Back: {},
  FocusSet: {},
  /** One panel's section list was dragged or nudged that wide; `null` goes back to the default. */
  Resized: { panel: Schema.String, width: Schema.NullOr(Schema.Number) },
  /** One panel's section content was dragged or nudged that wide; `null` goes back to the pane's default. */
  ResizedContent: { panel: Schema.String, width: Schema.NullOr(Schema.Number) },
})
export type SettingsSectionsMessage = typeof SettingsSectionsMessage.Type

const SettingsSectionsChild = Component.lazy('SettingsSections', () =>
  import('../views/settings-sections-component.ts').then(module => module.SettingsSections),
)

const FocusPanel = Command.make('FocusSettingsPanel', { args: {} }, () =>
  Effect.sync(() => {
    const element = document.querySelector('#settings-section-panel')
    if (element instanceof HTMLElement) element.focus()
    return SettingsSectionsMessage.FocusSet()
  }),
)

/**
 * A pick from the narrowed list lands inside the results the search drew: the page shows every matching setting under
 * its plugin's heading, so it scrolls to the picked section's group there (VS Code's settings editor scrolls its results
 * the same way). A section those results hold no heading for leaves them at their top, so a pick always lands somewhere.
 */
const RevealSection = Command.make('RevealSettingsSection', { args: { section: Schema.String } }, ({ section }) =>
  Effect.sync(() => {
    // `plugin:webmcp` and `config:webmcp` name their plugin after the colon; a value with none names one itself.
    const plugin = section.slice(section.indexOf(':') + 1)
    const target = document.getElementById(`config-group-${plugin}-title`) ?? document.getElementById('settings-section-panel')
    target?.scrollIntoView({ block: 'start' })
    return Component.noop
  }),
)

/** A frame: the Settings frame and its sections draw on the renders after the open, so the search may not be there yet. */
const nextFrame = Effect.promise(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))

/**
 * Settings opened on a wide screen: the caret goes to its search, so typing finds a setting (VS Code's settings editor,
 * DSH's settings page). The search draws some frames after the open, and the opened tab or dialog moves the focus on
 * its own (the dialog to its first control, sometimes in the same task the search drew in): the search takes it back
 * until a person presses a key or a pointer, never from where they moved it. A phone never runs this, so no keyboard
 * opens.
 */
const FocusSearch = Command.make('FocusSettingsSearch', { args: {} }, () => {
  let personActed = false
  const acted = () => {
    personActed = true
  }
  return Effect.gen(function* () {
    document.addEventListener('keydown', acted, true)
    document.addEventListener('pointerdown', acted, true)
    let settled = 0
    for (let frame = 0; frame < 300 && settled < 10 && !personActed; frame += 1) {
      const element = document.querySelector('#config-search')
      if (element instanceof HTMLElement) {
        if (document.activeElement !== element) element.focus()
        settled += 1
      }
      yield* nextFrame
    }
    return Component.noop
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        document.removeEventListener('keydown', acted, true)
        document.removeEventListener('pointerdown', acted, true)
      }),
    ),
  )
})

const WriteFilters = Command.make(
  'WriteSettingsFilters',
  { args: { query: Schema.String, modified: Schema.Boolean, origin: SettingsOrigin } },
  ({ query, modified, origin }) =>
    Effect.sync(() =>
      PageUrl.write({ configQ: query.trim() === '' ? null : query, configOnly: modified ? '1' : null, settingsIn: origin === 'all' ? null : origin }),
    ).pipe(Effect.as(Component.noop)),
)

interface SettingsSectionsStep {
  readonly model: SettingsSectionsModel
  readonly commands: ReadonlyArray<Command.Command<SettingsSectionsMessage | Component.Noop>>
  /** The section whose panel the user opened: the shell shows it. */
  readonly selected?: string
}

/** Both widths per panel, as this device keeps them: a reload opens each Settings panel as wide as it was left. */
const SettingsWidths = Schema.Struct({ list: Schema.Record(Schema.String, Schema.Number), content: Schema.Record(Schema.String, Schema.Number) })
type SettingsWidths = typeof SettingsWidths.Type

const widthsKey = 'maocode.settings.widths'
const noWidths: SettingsWidths = { list: {}, content: {} }
const decodeWidths = Schema.decodeUnknownOption(Schema.fromJsonString(SettingsWidths))

const readWidths = (): SettingsWidths => {
  try {
    return Option.getOrElse(decodeWidths(globalThis.localStorage.getItem(widthsKey) ?? ''), () => noWidths)
  } catch {
    return noWidths
  }
}

const RememberWidths = Command.make('RememberSettingsWidths', { args: SettingsWidths.fields }, widths =>
  Effect.sync(() => {
    try {
      globalThis.localStorage.setItem(widthsKey, JSON.stringify(widths))
    } catch {
      // No storage: the widths last until the page reloads.
    }
  }).pipe(Effect.as(Component.noop)),
)

const init = (): SettingsSectionsModel => {
  const url = PageUrl.read()
  const kept = readWidths()
  return {
    query: url.configQ,
    modified: url.configOnly,
    origin: url.settingsIn,
    focused: '',
    pushed: false,
    listWidths: kept.list,
    contentWidths: kept.content,
  }
}

/** One panel's width set (`null`: forgotten, back to the default), the others kept, and the result kept for the next load. */
const withWidth = (widths: Readonly<Record<string, number>>, panel: string, width: number | null) => {
  const { [panel]: _chosen, ...others } = widths
  return width === null ? others : { ...others, [panel]: width }
}

const resized = (model: SettingsSectionsModel): SettingsSectionsStep => ({
  model,
  commands: [RememberWidths.make({ list: model.listWidths, content: model.contentWidths })],
})

const writing = (model: SettingsSectionsModel): SettingsSectionsStep => ({
  model,
  commands: [WriteFilters.make({ query: model.query, modified: model.modified, origin: model.origin })],
})

const update = (model: SettingsSectionsModel, message: SettingsSectionsMessage): SettingsSectionsStep => {
  switch (message._tag) {
    case 'Filtered':
      return writing({ ...model, query: message.value })
    case 'ToggledModified':
      return writing({ ...model, modified: !model.modified })
    case 'ChoseOrigin':
      return writing({ ...model, origin: message.origin })
    case 'UrlState':
      return { model: { ...model, query: message.query, modified: message.modified, origin: message.origin }, commands: [] }
    case 'Focused':
      return { model: { ...model, focused: message.value }, commands: [] }
    case 'Opened': {
      // A section picked from the narrowed list stays within those results: the query keeps narrowing the list and the
      // page scrolls to that section there, so the search never disappears from the box (it was cleared here before).
      const opened = { ...model, focused: message.value, pushed: model.pushed || message.push }
      const revealed = SettingsGroups.searching(model) ? [RevealSection.make({ section: message.value })] : []
      return { model: opened, commands: [...revealed, ...(message.push ? [FocusPanel.make({})] : [])], selected: message.value }
    }
    case 'Back':
      return { model: { ...model, pushed: false }, commands: [] }
    case 'FocusSet':
      return { model, commands: [] }
    // Per panel instance: two Settings panels each keep the widths they were given, and a reset forgets one only.
    case 'Resized':
      return resized({ ...model, listWidths: withWidth(model.listWidths, message.panel, message.width === null ? null : clampListWidth(message.width)) })
    case 'ResizedContent':
      return resized({
        ...model,
        contentWidths: withWidth(model.contentWidths, message.panel, message.width === null ? null : clampContentWidth(message.width)),
      })
  }
}

/** The section list's width until a panel picks one, and the narrowest and widest a person can drag it (VS Code's). */
const defaultListWidth = 260
const narrowestListWidth = 180
const widestListWidth = 440
/** The splitter's own column: wide enough to grab, its line one pixel down the middle. */
const splitterWidth = 5

const clampListWidth = (width: number) => Math.round(Math.min(widestListWidth, Math.max(narrowestListWidth, width)))

/**
 * The shown section's content: until a panel picks a width it is 880 px, growing with a wide pane to 1200 px (VS Code's
 * settings editor grows its content to 1400 px; Linear keeps a narrow column). A dragged width holds between these.
 */
const defaultContentWidth = 'max(880px, min(1200px, 75cqi))'
const narrowestContentWidth = 560
const widestContentWidth = 2400

const clampContentWidth = (width: number) => Math.round(Math.min(widestContentWidth, Math.max(narrowestContentWidth, width)))

/** The width a panel's section list gets: the one it chose, else the default. */
const listWidth = (model: SettingsSectionsModel, panel: string): number => model.listWidths[panel] ?? defaultListWidth

/**
 * The grid the section list and the shown section share: the list at this panel's width, the splitter's column, then
 * the section. A stacked pane (a narrow sidebar, a phone) draws the two above each other instead, where the splitter is
 * hidden and a column template does nothing.
 */
const listColumns = (model: SettingsSectionsModel, panel: string): string => `${listWidth(model, panel)}px ${splitterWidth}px minmax(0, 1fr)`

/**
 * The splitter between them, as `views/column-handle-component.ts` draws the conversation's: the pointer is watched on
 * the window once pressed, so a drag that leaves the strip keeps resizing until it is released, the arrows nudge it
 * (Shift further), and Home or a double-click goes back to the default. The panel keeps the width; this reports moves.
 */
const ListSplitterProps = Schema.Struct({ width: Schema.Number, min: Schema.Number, max: Schema.Number })

const ListSplitterMessage = UiSchema.TaggedEnum({ Resized: { width: Schema.NullOr(Schema.Number) } })
const ListSplitterEvents = UiSchema.TaggedEnum({ Resized: { width: Schema.NullOr(Schema.Number) } })

/**
 * A drag on a handle, as the width it names: `widthAt` turns the pointer's x into a width, from the box the handle
 * measures against (the layout's left edge for the list; the centred content's middle, which it grows both ways from).
 */
const dragWidth = (widthAt: (handle: HTMLElement) => ((x: number) => number) | undefined) => (handle: HTMLElement) =>
  Stream.callback<number>(queue =>
    Effect.gen(function* () {
      const onDown = (down: PointerEvent) => {
        const measure = widthAt(handle)
        if (measure === undefined) return
        down.preventDefault()
        const onMove = (move: PointerEvent) => Queue.offerUnsafe(queue, Math.round(measure(move.clientX)))
        const onUp = () => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => handle.addEventListener('pointerdown', onDown)),
        () => Effect.sync(() => handle.removeEventListener('pointerdown', onDown)),
      )
      return yield* Effect.never
    }),
  )

const DragListWidth = Mount.makeStream(
  'DragSettingsListWidth',
  { args: {} },
  dragWidth(handle => {
    const layout = handle.closest('[data-settings-layout]')
    if (layout === null) return undefined
    const left = layout.getBoundingClientRect().left
    return x => x - left
  }),
)

const DragContentWidth = Mount.makeStream(
  'DragSettingsContentWidth',
  { args: {} },
  dragWidth(handle => {
    const page = handle.closest('[data-settings-page]')
    if (page === null) return undefined
    const box = page.getBoundingClientRect()
    const middle = box.left + box.width / 2
    return x => 2 * (x - middle)
  }),
)

const splitterStyles = {
  splitter: css.class({
    position: 'relative',
    cursor: 'col-resize',
    touchAction: 'none',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    // A stacked pane puts the list above the section: there is no boundary to drag there.
    wide: { paneCompact: { display: 'none' } },
    phone: { display: 'none' },
  }),
  // The content's handle: a strip over the page's right edge, its rule showing only while it is pointed at or focused
  // (VS Code's sashes), so a settings page reads as before until someone reaches for it.
  contentHandle: css.class({
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: '-3px',
    width: '6px',
    zIndex: 2,
    cursor: 'col-resize',
    touchAction: 'none',
    opacity: 0,
    _hover: { opacity: 1 },
    _focusVisible: { opacity: 1, outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
    wide: { paneCompact: { display: 'none' } },
    phone: { display: 'none' },
  }),
  // The rule the list's border used to draw, down the middle of the strip the pointer grabs.
  line: css.class({ position: 'absolute', inset: 0, width: '1px', marginInline: 'auto', backgroundColor: 'border', pointerEvents: 'none' }),
}

/**
 * A width handle: dragged, nudged with the arrows (Shift further), Home or a double-click for the default. The owner
 * keeps the width; the handle reports moves. One for the section list, one for the shown section's content.
 */
const makeSplitter = (options: {
  readonly name: string
  readonly part: string
  readonly label: string
  readonly tip: string
  readonly className: string
  readonly drag: typeof DragListWidth
}) =>
  Html.component({ name: options.name, props: ListSplitterProps, model: Schema.Struct({}), message: ListSplitterMessage, events: ListSplitterEvents }).make({
    init: $ => $.set({}),
    update: { Resized: ($, { width }) => $.emit(ListSplitterEvents.Resized({ width })) },
    view: h =>
      h.div
        .attr('data-part', options.part)
        .attr('role', 'separator')
        .attr('aria-orientation', 'vertical')
        .attr('aria-label', options.label)
        .attr('aria-valuemin', String(h.props.min))
        .attr('aria-valuemax', String(h.props.max))
        .attr('aria-valuenow', String(h.props.width))
        .attr('tabindex', '0')
        .attr('data-tip', options.tip)
        .class(options.className)
        .onMount(options.drag({}).pipe(Mount.map(width => ListSplitterMessage.Resized({ width }))))
        .on('dblclick', ListSplitterMessage.Resized({ width: null }))
        .on(
          'keydown',
          ({ key, shift }) => {
            const step = shift ? 64 : 16
            if (key === 'ArrowLeft') return ListSplitterMessage.Resized({ width: h.props.width - step })
            if (key === 'ArrowRight') return ListSplitterMessage.Resized({ width: h.props.width + step })
            return key === 'Home' ? ListSplitterMessage.Resized({ width: null }) : undefined
          },
          { preventDefault: true },
        )
        .children(h.span.class(splitterStyles.line).attr('aria-hidden', 'true')),
  })

/** The section list's splitter: `SettingsSectionsPart.view` draws it between the list and the shown section. */
export const SettingsListSplitter = makeSplitter({
  name: 'SettingsListSplitter',
  part: 'settings-list-splitter',
  label: 'Resize the settings sections',
  tip: 'Drag to resize the sections; double-click to reset',
  className: splitterStyles.splitter,
  drag: DragListWidth,
})

/** The shown section's content handle, on its right edge: the content grows both ways from the middle as it is dragged. */
export const SettingsContentHandle = makeSplitter({
  name: 'SettingsContentHandle',
  part: 'settings-content-handle',
  label: 'Resize the settings content',
  tip: 'Drag to resize the content; double-click to reset',
  className: splitterStyles.contentHandle,
  drag: DragContentWidth,
})

const maskOf = (name: string | undefined, fallback: string) => (name !== undefined && isMask(name) ? iconMasks[name] : fallback)

/** The shell's own sections, with the plugin whose settings each covers; always listed, and found by the palette. */
export const shellSections: ReadonlyArray<SettingsSection> = [
  {
    value: 'general',
    label: 'General',
    group: 'harness',
    category: 'general',
    plugin: 'web',
    icon: iconMasks.settings,
    keywords: 'all settings preferences options theme export import share',
    description: 'Preferences for maocode, your models and your plugins.',
  },
  {
    value: 'plugins',
    label: 'Plugins',
    group: 'harness',
    category: 'general',
    plugin: 'plugin-manager',
    icon: iconMasks.install,
    keywords: 'plugin extensions add-ons addons marketplace store install enable disable update revert versions packs',
    description: 'Install, turn on or off, update and revert plugins.',
  },
  {
    value: 'setup',
    label: 'Setup',
    group: 'harness',
    category: 'general',
    plugin: '',
    icon: iconMasks.listChecks,
    keywords: 'onboarding first run welcome accounts project theme recommended plugins',
    description: 'Walk through the first-run setup again.',
  },
]

/** Where each built-in Settings island sits and its one line; one not named here is Advanced, so it is never dropped. */
const islandSections = new Map<string, { readonly category: SettingsCategory; readonly description: string }>([
  ['health', { category: 'advanced', description: 'What works, what does not, and how to fix it.' }],
])

/**
 * Every section Settings can list now: the shell's own, the built-in islands while their plugin is on, each registered
 * `SettingsSection`, then a settings form for each plugin with settings and no section of its own. A registered section
 * is not checked against `plugins.list`: the registry drops it with its plugin's generation, and a nested plugin such
 * as `web-push` (inside `inbox`) contributes one without being listed there.
 */
const allSections = (registry: ShellRegistry, index: SettingsIndex, enabled: ReadonlyArray<string> | undefined): ReadonlyArray<SettingsSection> => {
  const builtIn = islands.flatMap(entry => {
    if (entry.place !== 'settings') return []
    const known = islandSections.get(entry.id)
    const section: SettingsSection = {
      value: `island:${entry.id}`,
      label: entry.label,
      group: 'harness',
      category: known?.category ?? 'advanced',
      plugin: '',
      icon: entry.icon,
      keywords: entry.id,
      description: known?.description ?? '',
    }
    return [section]
  })
  const contributed = [...registry.settingsSections()]
    .sort((left, right) => (left.rank ?? 0) - (right.rank ?? 0))
    .map(section => {
      const listed: SettingsSection = {
        value: `plugin:${section.id}`,
        label: section.title,
        group: section.group,
        category: section.category ?? (section.group === 'plugins' ? 'plugins' : 'advanced'),
        plugin: section.plugin ?? '',
        icon: maskOf(section.icon, iconMasks.settings),
        keywords: `${section.keywords ?? ''} ${section.plugin ?? ''}`,
        description: section.description ?? '',
        opens: section.opens ?? '',
        draws: section.draws ?? [],
      }
      return listed
    })
  const listed = [...shellSections, ...builtIn, ...contributed]
  return [...listed, ...SettingsGroups.generic(listed, index, enabled).map(section => ({ ...section, icon: iconMasks.wrench }))]
}

const styles = {
  // DSH's settings page: the list in its own column beside the shown section, each scrolling on its own, the splitter
  // between them; a phone shows one of the two at a time, and a narrow pane (a sidebar, a stacked half) stacks the list
  // above the section. The list's column is each panel's own width, so its template comes from `listColumns`.
  layout: css.class({
    display: 'grid',
    gridTemplateRows: 'minmax(0, 1fr)',
    flex: '1 1 auto',
    height: '100%',
    minHeight: 0,
    wide: { paneCompact: { display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
    phone: { display: 'flex', flexDirection: 'column', overflow: 'hidden' },
  }),
  // The list column: its own scroll. The rule against the section is the splitter's line, down the middle of its strip.
  host: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    minWidth: 0,
    minHeight: 0,
    paddingBlock: 2,
    paddingInline: 1.5,
    backgroundColor: 'bg-sidebar',
    wide: {
      paneCompact: {
        flex: '0 1 auto',
        maxHeight: '40%',
        overflowY: 'auto',
        borderBottomWidth: '1px',
        borderBottomStyle: 'solid',
        borderBottomColor: 'border',
      },
    },
    phone: { flex: '1 1 auto', padding: 2, backgroundColor: 'transparent' },
    '&[data-pushed="true"]': { flex: '0 0 auto', paddingBottom: 0 },
  }),
  /** A view drawn on the shared panel page loses its inset and its title here: the section header names it already. */
  panel: css.class({
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    wide: { paneCompact: { flex: '1 1 auto' } },
    phone: { flex: '1 1 auto' },
    '& [data-panel-page]': { padding: 0, maxWidth: 'none' },
    '& [data-panel-header]': { display: 'none' },
  }),
  page: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    boxSizing: 'border-box',
    width: '100%',
    maxWidth: defaultContentWidth,
    marginInline: 'auto',
    paddingTop: 1.5,
    paddingBottom: 3,
    paddingInline: 4,
    wide: { paneNarrow: { paddingTop: 0, paddingBottom: 1.5, paddingInline: 1.5, gap: 2 } },
    phone: { paddingTop: 0, paddingBottom: 1.5, paddingInline: 2, gap: 2 },
  }),
  // The section's head stays put while its settings scroll under it (owner round 13 item 10, DSH's settings page): the
  // page's own surface behind it and a quiet rule once content passes beneath.
  head: css.class({
    position: 'sticky',
    top: 0,
    zIndex: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    paddingTop: 1.5,
    paddingBottom: 1.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg',
    '[data-wb-dock] &': { backgroundColor: 'bg-sidebar' },
    // The Settings dialog is raised: a head painting the page's tone there was a dark band across it in dark mode.
    'dialog &': { backgroundColor: 'bg-raised' },
  }),
  titleRow: css.class({ display: 'flex', alignItems: 'center', gap: 1.25, minWidth: 0 }),
  headIcon: css.class({ flex: 'none', width: '20px', height: '20px', color: 'accent' }),
  title: css.class({
    margin: 0,
    minWidth: 0,
    fontSize: 'xl',
    fontWeight: 'semibold',
    letterSpacing: 'display',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  subtitle: css.class({ margin: 0, marginTop: -1, color: 'fg-muted', fontSize: 'md' }),
  // DSH's "DSH default" / "Plugin" tag: where the section comes from, quiet, at the end of the title row.
  origin: css.class({
    marginLeft: 'auto',
    flex: 'none',
    paddingInline: 1,
    paddingBlock: 0.25,
    borderRadius: 'sm',
    backgroundColor: 'bg-active',
    color: 'fg-muted',
    fontSize: 'xs',
    fontWeight: 'medium',
  }),
  tools: css.class({ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }),
  searchBox: css.class({ position: 'relative', display: 'flex', flex: '1 1 auto', minWidth: 0 }),
  searchIcon: css.class({ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'fg-subtle', pointerEvents: 'none' }),
  search: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    height: '36px',
    paddingLeft: 4,
    paddingRight: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    '&::placeholder': { color: 'fg-subtle' },
    phone: { height: '44px' },
  }),
  // DSH's Modified: a quiet button beside the search, on the search's own surface, pressed (the toggles' active fill, the
  // strong border, the text at full weight) while only changed settings are listed.
  modified: css.class({
    flex: 'none',
    height: '36px',
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'md',
    cursor: 'pointer',
    _hover: { color: 'fg', backgroundColor: 'bg-hover' },
    '&[aria-pressed="true"]': { backgroundColor: 'bg-active', borderColor: 'border-strong', color: 'fg', fontWeight: 'semibold' },
    phone: { height: '44px' },
  }),
}

interface SettingsSectionsInputs<M, R> {
  readonly selected: string
  readonly phone: boolean
  readonly registry: ShellRegistry
  readonly index: SettingsIndex
  /** The panel instance drawing this (the Settings tab's id, `''` for the dialog): it keeps the section list's width. */
  readonly panel: string
  /** The enabled plugins, once `plugins.list` answered. */
  readonly enabled: ReadonlyArray<string> | undefined
  /** False while the plugins' sections are on their way: the list draws once, with them, instead of moving as they arrive. */
  readonly listReady: boolean
  /** The shown section's panel. */
  readonly draw: (value: string) => View.Content<M, R>
  /** One plugin's settings as a form (`''`: every plugin's), under the search and the Modified filter. */
  readonly form: (input: {
    readonly plugin: string
    readonly query: string
    readonly modified: boolean
    /** Setting keys the shown section draws itself (`SettingsSection.draws`). */
    readonly omit?: ReadonlyArray<string>
  }) => View.Content<M, R>
  /** The left rail: its folders and every view on it (a kept section among them). */
  readonly rail: SettingsRail
  readonly wrap: (message: SettingsSectionsMessage) => M
  /** Runs one of the page's typed commands (`page.rail.*`): a ⋯ menu's choice. */
  readonly run: (command: PaletteCommand) => M
  /** The layout's own messages, as `page.layout.open` and `page.layout.close` send them. */
  readonly layout: (message: LayoutMessage) => M
}

interface SettingsRail {
  readonly folders: ReadonlyArray<{ readonly id: string; readonly name: string }>
  /** Each view on the left rail: its kind, the section a `settings-section` panel shows, and the folder holding it. */
  readonly kept: ReadonlyArray<{ readonly kind: string; readonly section: string; readonly panel: string; readonly folder: string }>
}

/** The search and Modified (DSH: under the section's title; on a phone's list, above the sections). */
const tools = <M>(h: Html.H<M>, model: SettingsSectionsModel, wrap: (message: SettingsSectionsMessage) => M) =>
  // Keyed: the description above it comes and goes with the search, and an unkeyed row would be redrawn, dropping the
  // caret from the field being typed into (owner round 13 item 12).
  h.div
    .key('settings-tools')
    .class(styles.tools)
    .children(
      h.div.class(styles.searchBox).children(
        h.span.class(classes(iconMasks.search, styles.searchIcon)).attr('aria-hidden', 'true'),
        h.input
          .attr('id', 'config-search')
          .attr('type', 'search')
          .class(styles.search)
          .attr('aria-label', 'Search settings')
          .attr('placeholder', 'Search settings')
          .value(model.query)
          .on('input', ({ value }) => wrap(SettingsSectionsMessage.Filtered({ value }))),
      ),
      h.button
        .attr('type', 'button')
        .attr('id', 'config-modified')
        .attr('aria-pressed', String(model.modified))
        .class(styles.modified)
        .on('click', wrap(SettingsSectionsMessage.ToggledModified()))
        .children('Modified'),
    )

/** The list's host and the shown section's panel; the host keeps one key so a push or a Back never remounts the list. */
const view = <M, R>(h: Html.H<M>, model: SettingsSectionsModel, inputs: SettingsSectionsInputs<M, R>) => {
  const all = allSections(inputs.registry, inputs.index, inputs.enabled)
  const searching = SettingsGroups.searching(model)
  const filter = { origin: model.origin, query: model.query, modified: model.modified }
  const matching = all.filter(section => SettingsGroups.matches(section, filter, inputs.index))
  const listed = matching.filter(section => SettingsGroups.inOrigin(section, model.origin))
  const grouped = SettingsGroups.group(listed)
  const flat = grouped.flatMap(group => group.sections)
  const active = all.find(section => section.value === inputs.selected) ?? all[0]
  const focused = flat.some(section => section.value === model.focused)
    ? model.focused
    : (flat.find(section => section.value === active?.value)?.value ?? flat[0]?.value ?? '')
  settingsSectionsFacts.publish({
    groups: grouped.map(group => ({
      title: group.title,
      category: group.category,
      sections: group.sections.map(section => ({
        value: section.value,
        label: section.label,
        icon: section.icon,
        index: flat.indexOf(section),
        opens: section.opens ?? '',
      })),
    })),
    folders: inputs.rail.folders,
    rail: inputs.rail.kept,
    counts: SettingsGroups.counts(matching),
    origin: model.origin,
    query: model.query,
    modified: model.modified,
    focused,
    selected: searching ? '' : (active?.value ?? ''),
    activeLabel: searching ? 'Search results' : (active?.label ?? ''),
    phone: inputs.phone,
    pushed: model.pushed,
  })
  const listedPhone = inputs.phone && !model.pushed
  const host = h.div
    .key('settings-sections-island')
    .attr('id', 'settings-sections-island')
    .class(styles.host)
    .attr('data-pushed', String(inputs.phone && model.pushed))
    .children(
      listedPhone ? tools(h, model, inputs.wrap) : null,
      // The plugins' sections join the list once their UI loaded: drawn before, the list's rows moved as they arrived.
      !inputs.listReady
        ? null
        : SettingsSectionsChild(h, {
            // One list per Settings panel: two instances of one key are two children at one path.
            key: `settings-sections:${inputs.panel}`,
            onEmit: event => {
              switch (event._tag) {
                case 'ChoseOrigin':
                  return inputs.wrap(SettingsSectionsMessage.ChoseOrigin({ origin: event.origin }))
                case 'Focused':
                  return inputs.wrap(SettingsSectionsMessage.Focused({ value: event.value }))
                case 'Opened':
                  return inputs.wrap(SettingsSectionsMessage.Opened({ value: event.value, push: event.push }))
                case 'Back':
                  return inputs.wrap(SettingsSectionsMessage.Back())
                case 'Ran':
                  return inputs.run(event.command)
                case 'OpenedPanel': {
                  // A row that opens a page opens that kind; a section kept in the sidebar opens on its own there.
                  const own = event.kind === ''
                  const to = event.docked ? { to: { _tag: 'Dock' as const, side: 'left' as const, index: inputs.rail.kept.length } } : {}
                  return inputs.layout(
                    LayoutMessage.OpenedPanel(
                      own
                        ? { kind: 'settings-section', params: { section: event.section }, title: event.title, ...to }
                        : { kind: event.kind, params: {}, ...to },
                    ),
                  )
                }
                case 'ClosedPanel':
                  return inputs.layout(LayoutMessage.ClosedTab({ panel: event.panel }))
                case 'PressedSource':
                  // The row starts the chunk's own gesture; a drop opens the section, or the page the row opens, there.
                  return inputs.layout(
                    LayoutMessage.PressedSource({
                      source:
                        event.kind === 'settings-section'
                          ? { kind: event.kind, params: { section: event.section }, title: event.title }
                          : { kind: event.kind, params: {}, title: event.title },
                      x: event.x,
                      y: event.y,
                    }),
                  )
              }
            },
          }),
    )
  // DSH's section head: the icon and the big title, the origin tag, one line under it, then the search and Modified.
  const head = (label: string, icon: string, origin: string | null, description: string) =>
    h.div
      .class(styles.head)
      .attr('data-settings-head', '')
      .children(
        h.div.class(styles.titleRow).children(
          h.span.class(classes(icon, styles.headIcon)).attr('aria-hidden', 'true'),
          h.h2.class(styles.title).attr('id', 'settings-section-title').children(label),
          origin === null
            ? null
            : h.span
                .class(styles.origin)
                .attr('data-settings-origin', origin)
                .children(origin === 'harness' ? 'maocode' : 'Plugin'),
        ),
        description === '' ? null : h.p.class(styles.subtitle).attr('id', 'settings-section-description').children(description),
        tools(h, model, inputs.wrap),
      )
  const panelBox = h.div.key('settings-section-panel').attr('id', 'settings-section-panel').attr('role', 'tabpanel').attr('tabindex', '-1').class(styles.panel)
  const firstOfPlugin = active !== undefined && active.plugin !== '' && all.find(section => section.plugin === active.plugin) === active
  const ownsForm =
    active !== undefined &&
    firstOfPlugin &&
    !active.value.startsWith('config:') &&
    active.value !== 'general' &&
    inputs.index.plugins.some(plugin => plugin.id === active.plugin && plugin.settings.length > 0)
  const results = model.modified && model.query.trim() === '' ? 'Modified settings' : 'Search results'
  // The content at the width this panel chose, else the pane's default; its handle on the right edge.
  const chosen = model.contentWidths[inputs.panel]
  const page = (...children: ReadonlyArray<View.Content<M, R> | null>) =>
    h.div
      .class(styles.page)
      .attr('data-settings-page', '')
      .style(chosen === undefined ? {} : { maxWidth: `${chosen}px` })
      .children(
        ...children,
        SettingsContentHandle(h, {
          key: `settings-content-handle:${inputs.panel}`,
          props: { width: chosen ?? 880, min: narrowestContentWidth, max: widestContentWidth },
          onEmit: event => inputs.wrap(SettingsSectionsMessage.ResizedContent({ panel: inputs.panel, width: event.width })),
        }),
      )
  const panel = searching
    ? panelBox
        .attr('aria-label', results)
        .attr('data-settings-section-panel', 'search')
        .children(page(head(results, iconMasks.search, null, ''), inputs.form({ plugin: '', query: model.query, modified: model.modified })))
    : active === undefined
      ? panelBox
      : panelBox
          .attr('aria-labelledby', 'settings-section-title')
          .attr('data-settings-section-panel', active.value)
          .children(
            page(
              head(active.label, active.icon, active.group, active.description),
              active.value.startsWith('config:') ? inputs.form({ plugin: active.plugin, query: '', modified: false }) : inputs.draw(active.value),
              ownsForm ? inputs.form({ plugin: active.plugin, query: '', modified: false, omit: active.draws ?? [] }) : null,
            ),
          )
  // A phone pushes the panel past the full-screen list, with Back; a wide page draws both columns, the splitter between.
  const columns = { gridTemplateColumns: listColumns(model, inputs.panel) }
  if (listedPhone) return h.div.class(styles.layout).attr('data-settings-layout', '').style(columns).children(host)
  return h.div
    .class(styles.layout)
    .attr('data-settings-layout', '')
    .style(columns)
    .children(
      host,
      SettingsListSplitter(h, {
        key: `settings-list-splitter:${inputs.panel}`,
        props: { width: listWidth(model, inputs.panel), min: narrowestListWidth, max: widestListWidth },
        onEmit: event => inputs.wrap(SettingsSectionsMessage.Resized({ panel: inputs.panel, width: event.width })),
      }),
      panel,
    )
}

export class SettingsSectionsPart {
  static readonly init = init
  static readonly update = update
  static readonly view = view
  static readonly sections = allSections
  static readonly focusSearch = FocusSearch.make
  /** The grid a panel's section list and shown section share (its width per panel instance). */
  static readonly columns = listColumns
}
