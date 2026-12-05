import { Command, Component, Subscription, UiSchema, type View } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, phoneTargets } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { iconMasks } from '@maocode/web-plugin/icons'
import { Effect, Queue, Schema, Stream } from 'effect'
import { inspectHide, inspectMode, ItemProvenance, uiProvenance } from '../contracts.ts'
import { SlotNode, SlotTrees } from '../slot-tree.ts'

/**
 * Inspect ("Why is this here?"), shaped like the browser devtools' picker (docs/research/inspect-ux-2026-12-05.md):
 * while inspect mode is on, the slot item under the pointer gets an outline and a small infobar (`plugin · slot`, as
 * Chrome's and Firefox's highlighter label the element); a click (or Alt+click with the mode off) pins it and opens the
 * docked Inspect panel at the right edge (a bottom sheet on a phone), as Chrome's Elements panel and Figma's Dev Mode
 * panel do: breadcrumbs up the slot tree (Firefox), the page's slot tree with arrow-key navigation (the markup view),
 * then grouped sections (Figma): Plugin, Contribution, Data, Settings layer, Actions. Escape closes the panel and ends
 * the mode.
 *
 * The panel only reads `ui.provenance` and acts through operations and page commands: `inspect.hide` (with Undo),
 * `plugins.disable` (Settings › Plugins: its impact dialog, notice and Undo), `settings.section` and `inspect.mode`.
 */

/** `operations.explain`'s answer, only the steps the panel lists. */
const Explained = Schema.Struct({ steps: Schema.Array(Schema.Struct({ contribution: Schema.String, plugin: Schema.String, phase: Schema.String })) })
const decodeExplained = Schema.decodeUnknownOption(Explained)

/** `ui.contributions`' slot items, only what the hover label needs: which plugin owns an item id. */
const Owned = Schema.Struct({ _tag: Schema.Literal('SlotItem'), id: Schema.String, plugin: Schema.String })
const decodeOwned = Schema.decodeUnknownOption(Owned)
const decodeEntries = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))

const Rect = Schema.Struct({ left: Schema.Number, top: Schema.Number, width: Schema.Number, height: Schema.Number })
type Rect = typeof Rect.Type

const Hover = Schema.Struct({ regionId: Schema.String, itemId: Schema.String, rect: Rect })

const Pinned = Schema.Struct({
  tree: Schema.Array(SlotNode),
  selected: Schema.Number,
  rect: Schema.NullOr(Rect),
  /** `null` while loading, and for a shell item no plugin contributed (`core:*`). */
  item: Schema.NullOr(ItemProvenance),
  loading: Schema.Boolean,
  error: Schema.String,
  /** The plan of `ui.contributions` once Explain was pressed: one line per step. */
  plan: Schema.NullOr(Schema.Array(Schema.String)),
  busy: Schema.Boolean,
  /** The item just hidden from here, so the panel offers Undo. */
  hidden: Schema.NullOr(Schema.Struct({ regionId: Schema.String, itemId: Schema.String })),
})
type Pinned = typeof Pinned.Type

const Model = Schema.Struct({
  outlines: Schema.Boolean,
  /** What the page-wide listener picks on right now: any click (`mode`), Alt+click (`alt`), or not listening yet. */
  picking: Schema.Literals(['none', 'alt', 'mode']),
  owners: Schema.Record(Schema.String, Schema.String),
  hover: Schema.NullOr(Hover),
  pinned: Schema.NullOr(Pinned),
})
type Model = typeof Model.Type

export const InspectMessage = UiSchema.TaggedEnum({
  ModeRead: { outlines: Schema.Boolean },
  Listening: { picking: Schema.Literals(['alt', 'mode']) },
  OwnersRead: { owners: Schema.Record(Schema.String, Schema.String) },
  Hovered: { hover: Schema.NullOr(Hover) },
  Picked: { tree: Schema.Array(SlotNode), selected: Schema.Number, rect: Schema.NullOr(Rect) },
  Selected: { id: Schema.Number },
  Moved: { key: Schema.String },
  Measured: { id: Schema.Number, rect: Schema.NullOr(Rect) },
  Escaped: {},
  Closed: {},
  PressedPicker: {},
  Focused: {},
  Loaded: { id: Schema.Number, item: Schema.NullOr(ItemProvenance) },
  Failed: { message: Schema.String },
  PressedExplain: {},
  Planned: { lines: Schema.Array(Schema.String) },
  PressedHide: {},
  Hid: { regionId: Schema.String, itemId: Schema.String },
  PressedUndoHide: {},
  Shown: {},
  PressedDisable: {},
  PressedSettings: {},
})
type InspectMessage = typeof InspectMessage.Type

const failed = (error: unknown) => Effect.succeed(InspectMessage.Failed({ message: describeError(error) }))

const panelPart = 'inspect-panel'
const selfItem = 'inspect.panel'

/** Every slot item wrapper of the page in document order, the inspector's own left out. */
const wrappers = () => [...document.querySelectorAll('[data-ui-item]')].filter(element => element.getAttribute('data-ui-item') !== selfItem)

/** The boxes an element draws: its own, or, for a `display: contents` wrapper or island host, its children's. */
const boxesOf = (element: Element, depth: number): ReadonlyArray<DOMRect> => {
  const box = element.getBoundingClientRect()
  if (box.width > 0 || box.height > 0) return [box]
  return depth === 0 ? [] : [...element.children].flatMap(child => boxesOf(child, depth - 1))
}

/** A wrapper is `display: contents` and has no box: its box is the union of what it draws. */
const boxOf = (wrapper: Element): Rect | null => {
  const boxes = [...wrapper.children].flatMap(child => boxesOf(child, 4))
  if (boxes.length === 0) return null
  const left = Math.min(...boxes.map(box => box.left))
  const top = Math.min(...boxes.map(box => box.top))
  return { left, top, width: Math.max(...boxes.map(box => box.right)) - left, height: Math.max(...boxes.map(box => box.bottom)) - top }
}

/** The page's slot tree, read from the region and item wrappers the shell draws. */
const readTree = (all: ReadonlyArray<Element>): ReadonlyArray<SlotNode> =>
  all.flatMap((wrapper, id) => {
    const regionId = wrapper.parentElement?.closest('[data-ui-region]')?.getAttribute('data-ui-region')
    const itemId = wrapper.getAttribute('data-ui-item')
    if (regionId === undefined || regionId === null || itemId === null) return []
    const outer = wrapper.parentElement?.closest('[data-ui-item]')
    const parent = outer === null || outer === undefined ? -1 : all.indexOf(outer)
    return [{ id, regionId, itemId, parent: parent === -1 ? null : parent }]
  })

/** The slot item wrapper under a pointer, never one inside the panel. */
const wrapperAt = (target: EventTarget | null) => {
  if (!(target instanceof Element) || target.closest(`[data-part="${panelPart}"]`) !== null) return undefined
  const wrapper = target.closest('[data-ui-item]')
  if (wrapper === null || wrapper.getAttribute('data-ui-item') === selfItem) return undefined
  return wrapper
}

const pickOf = (wrapper: Element) => {
  const all = wrappers()
  return InspectMessage.Picked({ tree: readTree(all), selected: all.indexOf(wrapper), rect: boxOf(wrapper) })
}

/** One item's provenance; a shell item (`core:*`) has none, so the panel says so instead of asking. */
export class LoadProvenance extends Command.Service<LoadProvenance>()('inspect/Load', {
  args: { id: Schema.Number, regionId: Schema.String, itemId: Schema.String },
  success: InspectMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, regionId, itemId }) =>
        itemId.startsWith('core:')
          ? Effect.succeed(InspectMessage.Loaded({ id, item: null }))
          : client.invoke(uiProvenance, { regionId, itemId }).pipe(
              Effect.map(answer => InspectMessage.Loaded({ id, item: answer.items[0] ?? null })),
              Effect.catch(failed),
            )
    }),
  )
}

/** Which plugin owns each slot item id, for the hover label; read once when the mode turns on. */
export class LoadOwners extends Command.Service<LoadOwners>()('inspect/Owners', { args: {}, success: InspectMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invokeById('ui.contributions', {}).pipe(
          Effect.map(answer => {
            const entries = decodeEntries(answer)
            const owned = (entries._tag === 'Some' ? entries.value : []).flatMap(entry => {
              const item = decodeOwned(entry)
              return item._tag === 'Some' ? [[item.value.id, item.value.plugin] as const] : []
            })
            return InspectMessage.OwnersRead({ owners: Object.fromEntries(owned) })
          }),
          Effect.catch(() => Effect.succeed(InspectMessage.OwnersRead({ owners: {} }))),
        )
    }),
  )
}

/** The box of the node the tree selected, measured again after a keyboard move or a breadcrumb. */
export class Measure extends Command.Service<Measure>()('inspect/Measure', { args: { id: Schema.Number }, success: InspectMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ id }) =>
      // After the next frame, so the tree row the selection just drew exists.
      Effect.promise(() => new Promise<number>(resolve => requestAnimationFrame(resolve))).pipe(
        Effect.map(() => {
          const wrapper = wrappers()[id]
          wrapper?.firstElementChild?.scrollIntoView({ block: 'nearest' })
          document.getElementById(`inspect-node-${id}`)?.scrollIntoView({ block: 'nearest' })
          return InspectMessage.Measured({ id, rect: wrapper === undefined ? null : boxOf(wrapper) })
        }),
      ),
    ),
  )
}

/** The plan of `ui.contributions`: every contribution that adds entries, in order, the item's among them. */
export class ExplainPlan extends Command.Service<ExplainPlan>()('inspect/Explain', { args: {}, success: InspectMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invokeById('operations.explain', { operation: 'ui.contributions' }).pipe(
          Effect.map(answer => {
            const steps = decodeExplained(answer)
            const lines = steps._tag === 'Some' ? steps.value.steps.map(step => `${step.phase} ${step.contribution}`) : []
            return InspectMessage.Planned({ lines })
          }),
          Effect.catch(failed),
        )
    }),
  )
}

export class HideItem extends Command.Service<HideItem>()('inspect/Hide', {
  args: { regionId: Schema.String, itemId: Schema.String, hidden: Schema.Boolean },
  success: InspectMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ regionId, itemId, hidden }) =>
        client
          .invoke(inspectHide, { regionId, itemId, hidden })
          .pipe(Effect.as(hidden ? InspectMessage.Hid({ regionId, itemId }) : InspectMessage.Shown()), Effect.catch(failed))
    }),
  )
}

/** The mode as the plugin's config says, read again on every generation (a `config.set` swaps one in). */
const mode = Stream.unwrap(
  KernelClient.use(client =>
    Effect.succeed(
      Stream.concat(Stream.make(0), client.generations).pipe(
        Stream.mapEffect(() => client.invoke(inspectMode, {}).pipe(Effect.map(answer => InspectMessage.ModeRead({ outlines: answer.outlines })))),
      ),
    ),
  ),
).pipe(Stream.catchCause(() => Stream.empty))

/**
 * The page-wide picker. Alt+click always pins; with the mode on, a plain click or tap pins too and the pointer's item
 * is reported for the hover outline. The press under a pick is swallowed, so the control under it never opens a menu.
 * Escape anywhere closes the panel and ends the mode.
 */
const picks = (outlines: boolean) =>
  Stream.callback<InspectMessage>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        let hovered: Element | undefined
        const picking = (event: MouseEvent) => (outlines || event.altKey) && wrapperAt(event.target) !== undefined
        const onClick = (event: MouseEvent) => {
          if (!picking(event)) return
          const wrapper = wrapperAt(event.target)
          if (wrapper === undefined) return
          event.preventDefault()
          event.stopPropagation()
          Queue.offerUnsafe(queue, pickOf(wrapper))
        }
        const onPress = (event: MouseEvent) => {
          if (!picking(event)) return
          event.preventDefault()
          event.stopPropagation()
        }
        const onMove = (event: PointerEvent) => {
          if (!outlines || event.pointerType === 'touch') return
          const wrapper = wrapperAt(event.target)
          if (wrapper === hovered) return
          hovered = wrapper
          const regionId = wrapper?.parentElement?.closest('[data-ui-region]')?.getAttribute('data-ui-region')
          const itemId = wrapper?.getAttribute('data-ui-item')
          const rect = wrapper === undefined ? null : boxOf(wrapper)
          Queue.offerUnsafe(
            queue,
            InspectMessage.Hovered({
              hover:
                regionId === undefined || regionId === null || itemId === undefined || itemId === null || rect === null ? null : { regionId, itemId, rect },
            }),
          )
        }
        const onKey = (event: KeyboardEvent) => {
          if (event.key === 'Escape') Queue.offerUnsafe(queue, InspectMessage.Escaped())
        }
        document.addEventListener('click', onClick, true)
        document.addEventListener('pointerdown', onPress, true)
        document.addEventListener('mousedown', onPress, true)
        document.addEventListener('pointermove', onMove, true)
        document.addEventListener('keydown', onKey)
        Queue.offerUnsafe(queue, InspectMessage.Listening({ picking: outlines ? 'mode' : 'alt' }))
        return () => {
          document.removeEventListener('click', onClick, true)
          document.removeEventListener('pointerdown', onPress, true)
          document.removeEventListener('mousedown', onPress, true)
          document.removeEventListener('pointermove', onMove, true)
          document.removeEventListener('keydown', onKey)
        }
      }),
      remove => Effect.sync(remove),
    ).pipe(Effect.andThen(Effect.never)),
  )

const styles = {
  box: css.class({
    position: 'fixed',
    zIndex: 59,
    pointerEvents: 'none',
    boxSizing: 'border-box',
    borderRadius: 'sm',
    left: 'var(--inspect-left)',
    top: 'var(--inspect-top)',
    width: 'var(--inspect-width)',
    height: 'var(--inspect-height)',
  }),
  hoverBox: css.class({
    outline: '1px solid',
    outlineColor: 'accent',
    $raw: { backgroundColor: 'color-mix(in srgb, var(--mao-color-accent) 10%, transparent)' },
  }),
  pinnedBox: css.class({ outline: '2px solid', outlineColor: 'accent', outlineOffset: '1px' }),
  infobar: css.class({
    position: 'fixed',
    zIndex: 59,
    pointerEvents: 'none',
    display: 'flex',
    gap: 0.5,
    alignItems: 'baseline',
    maxWidth: 'min(420px, calc(100vw - 16px))',
    paddingInline: 1,
    paddingBlock: 0.5,
    borderRadius: 'sm',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    color: 'fg',
    fontSize: 'xs',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    left: 'var(--inspect-label-left)',
    top: 'var(--inspect-label-top)',
  }),
  panel: css.class({
    position: 'fixed',
    zIndex: 60,
    top: 0,
    right: 0,
    bottom: 0,
    boxSizing: 'border-box',
    width: '360px',
    display: 'flex',
    flexDirection: 'column',
    borderLeftWidth: '1px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'border',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    fontSize: 'sm',
    phone: {
      top: 'auto',
      left: 0,
      width: 'auto',
      maxHeight: '72dvh',
      borderLeftWidth: 0,
      borderTopWidth: '1px',
      borderTopStyle: 'solid',
      borderTopColor: 'border',
      borderTopLeftRadius: 'lg',
      borderTopRightRadius: 'lg',
      boxShadow: 'palette',
      $raw: { paddingBottom: 'env(safe-area-inset-bottom)' },
    },
  }),
  grabber: css.class({
    display: 'none',
    alignSelf: 'center',
    width: '36px',
    height: '4px',
    marginTop: 1,
    borderRadius: 'full',
    backgroundColor: 'border-strong',
    phone: { display: 'block' },
  }),
  head: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    paddingInline: 1.5,
    paddingBlock: 1,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  title: css.class({ flex: 1, margin: 0, fontSize: 'sm', fontWeight: 'semibold' }),
  crumbs: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 0.5,
    margin: 0,
    paddingInline: 1.5,
    paddingBlock: 1,
    listStyle: 'none',
    fontFamily: 'mono',
    fontSize: 'xs',
    color: 'fg-subtle',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  crumb: css.class({
    padding: 0,
    border: 0,
    background: 'none',
    color: 'inherit',
    font: 'inherit',
    cursor: 'pointer',
    borderRadius: 'sm',
    _hover: { color: 'fg' },
    '&[aria-current]': { color: 'accent-ink', fontWeight: 'semibold' },
  }),
  tree: css.class({
    flex: '0 1 auto',
    maxHeight: '38%',
    minHeight: '96px',
    margin: 0,
    paddingBlock: 0.5,
    paddingInline: 0,
    listStyle: 'none',
    overflowY: 'auto',
    fontFamily: 'mono',
    fontSize: 'xs',
    outline: 'none',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    '&:focus-visible [aria-selected="true"]': { outline: '1px solid', outlineColor: 'accent', outlineOffset: '-1px' },
    phone: { maxHeight: '144px' },
  }),
  owner: css.class({ marginLeft: 1, color: 'fg-muted' }),
  picker: css.class({ '&[aria-pressed="true"]': { backgroundColor: 'accent-subtle', color: 'accent-ink' } }),
  regionRow: css.class({ paddingRight: 1, color: 'fg-subtle', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', paddingBlock: 0.25 }),
  itemRow: css.class({
    paddingRight: 1,
    paddingBlock: 0.25,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    _hover: { backgroundColor: 'bg-hover' },
    '&[aria-selected="true"]': { backgroundColor: 'accent-subtle', color: 'fg' },
    phone: { minHeight: '32px', display: 'flex', alignItems: 'center' },
  }),
  body: css.class({ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }),
  /** Actions stay in reach at the panel's foot however long the facts above them run. */
  footer: css.class({
    position: 'sticky',
    bottom: 0,
    marginTop: 'auto',
    backgroundColor: 'bg-raised',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    borderBottomWidth: 0,
  }),
  section: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    paddingInline: 1.5,
    paddingBlock: 1,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  sectionTitle: css.class({ margin: 0, fontSize: 'xs', fontWeight: 'semibold', color: 'fg-subtle' }),
  facts: css.class({ display: 'grid', gridTemplateColumns: '88px 1fr', columnGap: 1, rowGap: 0.5, margin: 0 }),
  term: css.class({ color: 'fg-subtle', fontSize: 'xs', lineHeight: 'normal' }),
  value: css.class({ margin: 0, minWidth: 0, fontSize: 'xs', lineHeight: 'normal', overflowWrap: 'anywhere' }),
  mono: css.class({ fontFamily: 'mono' }),
  muted: css.class({ color: 'fg-muted' }),
  plan: css.class({
    margin: 0,
    padding: 0,
    listStyle: 'none',
    color: 'fg-subtle',
    fontFamily: 'mono',
    fontSize: 'xs',
    '& [data-current]': { color: 'accent-ink', fontWeight: 'semibold' },
  }),
  mark: css.class({ color: 'accent-ink', fontWeight: 'semibold' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5 }),
  link: css.class({
    padding: 0,
    border: 0,
    background: 'none',
    color: 'accent-ink',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { textDecoration: 'underline' },
  }),
  notice: css.class({ display: 'flex', alignItems: 'center', gap: 1, margin: 0, fontSize: 'xs', color: 'fg-muted' }),
  error: css.class({ margin: 0, color: 'danger-ink', fontSize: 'xs' }),
  empty: css.class({ margin: 0, paddingInline: 1.5, paddingBlock: 1, color: 'fg-muted', fontSize: 'xs' }),
}

const layerWord = (layer: string | null) => (layer === null ? 'unknown' : layer)

const boxStyle = (rect: Rect) => ({
  '--inspect-left': `${Math.round(rect.left)}px`,
  '--inspect-top': `${Math.round(rect.top)}px`,
  '--inspect-width': `${Math.round(rect.width)}px`,
  '--inspect-height': `${Math.round(rect.height)}px`,
})

/** The infobar above the box, or below it when it would leave the top (Firefox's flip). */
const labelStyle = (rect: Rect) => ({
  '--inspect-label-left': `max(8px, min(${Math.round(rect.left)}px, calc(100vw - 428px)))`,
  '--inspect-label-top': rect.top >= 28 ? `${Math.round(rect.top - 26)}px` : `${Math.round(rect.top + rect.height + 4)}px`,
})

/**
 * The plan's lines worth reading: the implementation first, then the item's own step with one step on each side,
 * numbered as `operations.explain` orders them; a gap reads `…`.
 */
const planWindow = (lines: ReadonlyArray<string>, contribution: string | null) => {
  const current = contribution === null ? -1 : lines.findIndex(line => line.endsWith(` ${contribution}`))
  const shown = new Set([0, current - 1, current, current + 1].filter(index => index >= 0 && index < lines.length))
  return [...shown]
    .toSorted((left, right) => left - right)
    .flatMap((index, position, all) => [
      ...(position > 0 && index - (all[position - 1] ?? index) > 1 ? [{ text: '…', current: false }] : []),
      { text: `${index + 1}/${lines.length} ${lines[index] ?? ''}`, current: index === current },
    ])
}

const ownerOf = (owners: Model['owners'], itemId: string) => (itemId.startsWith('core:') ? 'shell' : (owners[itemId] ?? '?'))

const TreeRef = Html.ref('InspectTree', 'ul')

type H = Html.H<InspectMessage>

const fact = (h: H, term: string, ...value: ReadonlyArray<View.Content<InspectMessage>>) => [
  h.dt.class(styles.term).children(term),
  h.dd.class(styles.value).children(...value),
]

const section = (h: H, name: string, ...content: ReadonlyArray<View.Content<InspectMessage> | null>) =>
  h.section
    .class(name === 'Actions' ? classes(styles.section, styles.footer) : styles.section)
    .attr('data-inspect-section', name.toLowerCase().replaceAll(' ', '-'))
    .attr('aria-label', name)
    .children(h.h3.class(styles.sectionTitle).children(name), ...content)

const details = (h: H, pinned: Pinned, node: SlotNode) => {
  const item = pinned.item
  const button = (options: { readonly action: string; readonly label: string; readonly message: InspectMessage; readonly danger?: boolean }) =>
    h.button
      .attr('type', 'button')
      .class(options.danger === true ? buttonClasses.danger : buttonClasses.secondarySm)
      .attr('data-inspect-action', options.action)
      .attr('disabled', pinned.busy || pinned.loading ? '' : undefined)
      .on('click', options.message)
      .children(options.label)
  const actions = section(
    h,
    'Actions',
    pinned.hidden === null
      ? null
      : h.p
          .class(styles.notice)
          .attr('role', 'status')
          .attr('data-part', 'inspect-hidden')
          .children(
            `Hid ${pinned.hidden.itemId}`,
            h.button
              .attr('type', 'button')
              .class(styles.link)
              .attr('data-inspect-action', 'undo-hide')
              .on('click', InspectMessage.PressedUndoHide())
              .children('Undo'),
          ),
    h.div
      .class(styles.actions)
      .children(
        button({ action: 'hide', label: 'Hide item', message: InspectMessage.PressedHide() }),
        item === null ? null : button({ action: 'disable', label: 'Disable plugin…', message: InspectMessage.PressedDisable(), danger: true }),
        item === null ? null : button({ action: 'settings', label: 'Plugin settings', message: InspectMessage.PressedSettings() }),
      ),
  )
  if (pinned.loading) return [h.p.class(styles.empty).children('Reading…')]
  if (item === null)
    return [
      section(h, 'Plugin', h.dl.class(styles.facts).children(...fact(h, 'Owner', h.span.class(styles.muted).children('the shell draws this itself')))),
      section(h, 'Settings layer', h.dl.class(styles.facts).children(...fact(h, 'Layout', h.span.class(styles.mono).children('web.regions')))),
      pinned.error === '' ? null : h.p.class(styles.empty).attr('role', 'alert').children(pinned.error),
      actions,
    ]
  return [
    section(
      h,
      'Plugin',
      h.dl
        .class(styles.facts)
        .children(
          ...fact(h, 'Name', h.span.class(styles.mark).attr('data-inspect-plugin', item.plugin.id).children(item.plugin.id)),
          ...fact(
            h,
            'Version',
            h.span.class(styles.mono).children(`${item.plugin.version ?? '?'}${item.plugin.hash === null ? '' : ` · ${item.plugin.hash.slice(0, 8)}`}`),
          ),
          ...fact(h, 'State', h.span.attr('data-inspect-state', item.plugin.on ? 'on' : 'off').children(item.plugin.on ? 'on' : 'off')),
        ),
    ),
    section(
      h,
      'Contribution',
      h.dl
        .class(styles.facts)
        .children(
          ...fact(h, 'Slot', h.span.class(styles.mono).children(`${node.regionId} › ${node.itemId}`)),
          ...fact(h, 'Placed by', h.span.class(styles.mono).children(`${item.producedBy.operation} ← ${item.producedBy.contribution ?? '?'}`)),
          ...fact(h, 'Rank', h.span.class(styles.mono).children(item.rank === null ? '—' : String(item.rank))),
        ),
      pinned.plan === null
        ? h.div.children(
            h.button
              .attr('type', 'button')
              .class(styles.link)
              .attr('data-inspect-action', 'explain')
              .on('click', InspectMessage.PressedExplain())
              .children('Explain the plan'),
          )
        : h.ol
            .class(styles.plan)
            .attr('data-part', 'inspect-plan')
            .attr('aria-label', 'The plan of ui.contributions')
            .children(
              ...planWindow(pinned.plan, item.producedBy.contribution).map(row => h.li.attr('data-current', row.current ? '' : undefined).children(row.text)),
            ),
    ),
    section(h, 'Data', h.dl.class(styles.facts).children(...fact(h, 'Loads', h.span.class(styles.mono).children(item.loads)))),
    section(
      h,
      'Settings layer',
      h.dl
        .class(styles.facts)
        .children(
          ...fact(h, `${item.plugin.id}.enabled`, h.span.attr('data-inspect-layer', 'enabled').children(layerWord(item.plugin.enabledBy))),
          ...fact(
            h,
            'web.regions',
            h.span.children(`${layerWord(item.layout.layer)} · ${item.layout.hidden ? 'hidden' : item.layout.first ? 'drawn first' : 'contribution order'}`),
          ),
        ),
    ),
    pinned.error === '' ? null : h.p.class(styles.empty).attr('role', 'alert').children(pinned.error),
    actions,
  ]
}

const panelView = (h: H, model: Model, pinned: Pinned) => {
  const node = pinned.tree.find(candidate => candidate.id === pinned.selected)
  const crumbs = SlotTrees.ancestry({ tree: pinned.tree, id: pinned.selected })
  const rows = SlotTrees.rows({ tree: pinned.tree, selected: pinned.selected })
  return h.aside
    .class(classes(styles.panel, phoneTargets))
    .attr('data-part', panelPart)
    .attr('role', 'dialog')
    .attr('aria-label', 'Inspect')
    .attr('data-inspect-item', node?.itemId)
    .children(
      h.div.class(styles.grabber),
      h.div.class(styles.head).children(
        h.h2.class(styles.title).children('Inspect'),
        h.button
          .attr('type', 'button')
          .class(classes(buttonClasses.iconSm, styles.picker))
          .attr('aria-label', model.outlines ? 'Stop picking' : 'Pick an item')
          .attr('aria-pressed', model.outlines ? 'true' : 'false')
          .attr('data-tip', model.outlines ? 'Stop picking' : 'Pick an item')
          .attr('data-inspect-action', 'picker')
          .on('click', InspectMessage.PressedPicker())
          .children(h.span.class(iconMasks.search).attr('aria-hidden', 'true')),
        h.button
          .attr('type', 'button')
          .class(buttonClasses.iconSm)
          .attr('aria-label', 'Close')
          .attr('data-tip', 'Close · Esc')
          .attr('data-inspect-action', 'close')
          .on('click', InspectMessage.Closed())
          .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
      ),
      h.nav.attr('aria-label', 'Slot path').children(
        h.ol
          .class(styles.crumbs)
          .attr('data-part', 'inspect-crumbs')
          .children(
            ...crumbs.flatMap((crumb, index) => [
              index === 0 ? null : h.li.attr('aria-hidden', 'true').children('›'),
              h.li.children(
                h.button
                  .attr('type', 'button')
                  .class(styles.crumb)
                  .attr('aria-current', crumb.id === pinned.selected ? 'location' : undefined)
                  .attr('data-tip', `${crumb.regionId} › ${crumb.itemId}`)
                  .on('click', InspectMessage.Selected({ id: crumb.id }))
                  .children(crumb.itemId),
              ),
            ]),
          ),
      ),
      h.ul
        .ref(TreeRef)
        .class(styles.tree)
        .attr('role', 'tree')
        .attr('aria-label', 'Page slots')
        .attr('tabindex', '0')
        .attr('data-part', 'inspect-tree')
        .attr('aria-activedescendant', `inspect-node-${pinned.selected}`)
        .on(
          'keydown',
          ({ key, editable }) =>
            !editable && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key) ? InspectMessage.Moved({ key }) : undefined,
          {
            preventDefault: true,
          },
        )
        .children(
          ...rows.map(row =>
            row._tag === 'Region'
              ? h.li
                  .class(styles.regionRow)
                  .attr('role', 'presentation')
                  .style({ paddingInlineStart: `${8 + row.depth * 12}px` })
                  .children(row.regionId)
              : h.li
                  .key(String(row.node.id))
                  .class(styles.itemRow)
                  .attr('role', 'treeitem')
                  .attr('id', `inspect-node-${row.node.id}`)
                  .attr('data-inspect-node', row.node.itemId)
                  .attr('aria-selected', row.node.id === pinned.selected ? 'true' : 'false')
                  .attr('aria-expanded', pinned.tree.some(child => child.parent === row.node.id) ? (row.expanded ? 'true' : 'false') : undefined)
                  .style({ paddingInlineStart: `${20 + row.depth * 12}px` })
                  .on('click', InspectMessage.Selected({ id: row.node.id }))
                  .children(row.node.itemId, h.span.class(styles.owner).children(ownerOf(model.owners, row.node.itemId))),
          ),
        ),
      h.div.class(styles.body).children(...(node === undefined ? [h.p.class(styles.empty).children('This item left the page.')] : details(h, pinned, node))),
    )
}

const Def = Html.component({ name: 'Inspector', model: Model, message: InspectMessage, events: IslandEvents })

/** One node of the pinned tree selected: the panel state, and the commands that measure its box and read its provenance. */
const selection = (pinned: Pinned, id: number) => {
  const node = pinned.tree.find(candidate => candidate.id === id)
  if (node === undefined || id === pinned.selected) return undefined
  return {
    pinned: { ...pinned, selected: id, item: null, loading: true, error: '', plan: null, busy: false },
    commands: [Measure.make({ id }), LoadProvenance.make({ id, regionId: node.regionId, itemId: node.itemId })] as const,
  }
}

const modeCommand = (on: boolean) => IslandEvents.RunCommand({ command: 'inspect.mode', input: { on } })

export const InspectorNoDeps = Def.make({
  init: $ => $.set({ outlines: false, picking: 'none', owners: {}, hover: null, pinned: null }),
  subscriptions: ({ model }) => [Subscription.make('mode', mode), Subscription.make('picks', model.outlines, picks)],
  update: {
    Listening: ($, { picking }) => $.evolve({ picking }),
    ModeRead: ($, { outlines }) => {
      const next = $.evolve({ outlines, hover: outlines ? $.model.hover : null })
      return outlines && !$.model.outlines ? next.run(LoadOwners.make()) : next
    },
    OwnersRead: ($, { owners }) => $.evolve({ owners }),
    Hovered: ($, { hover }) => $.evolve({ hover }),
    Picked: ($, { tree, selected, rect }) => {
      const node = tree.find(candidate => candidate.id === selected)
      if (node === undefined) return $
      const pinned: Pinned = { tree, selected, rect, item: null, loading: true, error: '', plan: null, busy: false, hidden: null }
      const next = $.evolve({ pinned }).run(
        LoadProvenance.make({ id: selected, regionId: node.regionId, itemId: node.itemId }),
        Measure.make({ id: selected }),
        HtmlCommand.focus(TreeRef, () => InspectMessage.Focused()),
      )
      return Object.keys($.model.owners).length === 0 ? next.run(LoadOwners.make()) : next
    },
    Selected: ($, { id }) => {
      const next = $.model.pinned === null ? undefined : selection($.model.pinned, id)
      return next === undefined ? $ : $.evolve({ pinned: next.pinned }).run(...next.commands)
    },
    Moved: ($, { key }) => {
      const pinned = $.model.pinned
      const next = pinned === null ? undefined : selection(pinned, SlotTrees.move({ tree: pinned.tree, selected: pinned.selected, key }))
      return next === undefined ? $ : $.evolve({ pinned: next.pinned }).run(...next.commands)
    },
    Measured: ($, { id, rect }) => ($.model.pinned === null || $.model.pinned.selected !== id ? $ : $.evolve({ pinned: { ...$.model.pinned, rect } })),
    Focused: $ => $,
    // Escape steps back one level: the panel first, then the mode (Chrome's picker, VS Code's Inspect Context Keys).
    Escaped: $ => {
      if ($.model.pinned !== null) return $.evolve({ pinned: null, hover: null }).emit(...($.model.outlines ? [modeCommand(false)] : []))
      return $.model.outlines ? $.evolve({ hover: null }).emit(modeCommand(false)) : $
    },
    Closed: $ => $.evolve({ pinned: null }),
    PressedPicker: $ => $.emit(modeCommand(!$.model.outlines)),
    Loaded: ($, { id, item }) => {
      const pinned = $.model.pinned
      return pinned === null || pinned.selected !== id ? $ : $.evolve({ pinned: { ...pinned, item, loading: false } })
    },
    Failed: ($, { message }) => {
      const pinned = $.model.pinned
      return pinned === null ? $ : $.evolve({ pinned: { ...pinned, loading: false, busy: false, error: message } })
    },
    PressedExplain: $ => ($.model.pinned === null ? $ : $.run(ExplainPlan.make())),
    Planned: ($, { lines }) => ($.model.pinned === null ? $ : $.evolve({ pinned: { ...$.model.pinned, plan: lines } })),
    PressedHide: $ => {
      const pinned = $.model.pinned
      const node = pinned?.tree.find(candidate => candidate.id === pinned.selected)
      if (pinned === null || node === undefined || pinned.busy) return $
      return $.evolve({ pinned: { ...pinned, busy: true, error: '' } }).run(HideItem.make({ regionId: node.regionId, itemId: node.itemId, hidden: true }))
    },
    Hid: ($, hidden) => {
      const pinned = $.model.pinned
      if (pinned === null) return $
      return $.evolve({ pinned: { ...pinned, busy: false, hidden, rect: null } }).run(LoadProvenance.make({ id: pinned.selected, ...hidden }))
    },
    PressedUndoHide: $ => {
      const pinned = $.model.pinned
      if (pinned === null || pinned.hidden === null || pinned.busy) return $
      return $.evolve({ pinned: { ...pinned, busy: true } }).run(HideItem.make({ ...pinned.hidden, hidden: false }))
    },
    Shown: $ => {
      const pinned = $.model.pinned
      const node = pinned?.tree.find(candidate => candidate.id === pinned.selected)
      if (pinned === null || node === undefined) return $
      return $.evolve({ pinned: { ...pinned, busy: false, hidden: null } }).run(
        Measure.make({ id: pinned.selected }),
        LoadProvenance.make({ id: pinned.selected, regionId: node.regionId, itemId: node.itemId }),
      )
    },
    PressedDisable: $ => {
      const item = $.model.pinned?.item
      if (item === null || item === undefined) return $
      return $.evolve({ pinned: null }).emit(IslandEvents.RunCommand({ command: 'plugins.disable', input: { id: item.plugin.id } }))
    },
    PressedSettings: $ => {
      const item = $.model.pinned?.item
      if (item === null || item === undefined) return $
      return $.evolve({ pinned: null }).emit(IslandEvents.RunCommand({ command: 'settings.section', input: { section: `plugin:${item.plugin.id}` } }))
    },
  },
  view: (h, model) =>
    h.div
      .attr('data-inspect', model.outlines ? 'on' : 'off')
      .attr('data-inspect-picking', model.picking)
      .children(
        model.pinned?.rect === null || model.pinned === null
          ? null
          : h.div.class(classes(styles.box, styles.pinnedBox)).attr('data-part', 'inspect-selected').style(boxStyle(model.pinned.rect)),
        model.hover === null
          ? null
          : [
              h.div.class(classes(styles.box, styles.hoverBox)).attr('data-part', 'inspect-hover').style(boxStyle(model.hover.rect)),
              h.div
                .class(styles.infobar)
                .attr('data-part', 'inspect-infobar')
                .style(labelStyle(model.hover.rect))
                .children(
                  h.span.class(styles.mark).children(ownerOf(model.owners, model.hover.itemId)),
                  h.span.class(styles.mono).children(`· ${model.hover.regionId}`),
                ),
            ],
        model.pinned === null ? null : panelView(h, model, model.pinned),
      ),
})

export const Inspector = InspectorNoDeps.pipe(Component.provide([LoadProvenance.layer, LoadOwners.layer, Measure.layer, ExplainPlan.layer, HideItem.layer]))

export default { component: Inspector, events: IslandEvents } satisfies IslandModule
