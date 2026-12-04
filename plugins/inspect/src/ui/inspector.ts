import { Command, Component, Subscription, UiSchema, type View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, phoneTargets } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Queue, Schema, Stream } from 'effect'
import { inspectHide, inspectMode, ItemProvenance, uiProvenance } from '../contracts.ts'

/**
 * "Why is this here?" (Inspect): Alt+click any item of the page, or long-press one on a phone while inspect mode is on,
 * and an 8 px card says which plugin put it there, at which version, through which contribution of `ui.contributions`,
 * and which config layer decided it. Borrowed from the browser devtools' element picker (pick, then a card), Figma's
 * layer selection (the outline of every layer while picking) and VS Code's "Inspect Editor Tokens and Scopes" (a small
 * card of where a thing comes from, with the rule that set it).
 *
 * The card only reads `ui.provenance` and acts through operations: `inspect.hide` (web.regions), `plugins.disable` with
 * an Undo that runs `plugins.enable`, and the page command `settings.section` for the plugin's settings.
 */

/** `operations.explain`'s answer, only the steps the card lists. */
const Explained = Schema.Struct({ steps: Schema.Array(Schema.Struct({ contribution: Schema.String, plugin: Schema.String, phase: Schema.String })) })
const decodeExplained = Schema.decodeUnknownOption(Explained)

const Card = Schema.Struct({
  regionId: Schema.String,
  itemId: Schema.String,
  x: Schema.Number,
  y: Schema.Number,
  /** The window's height at the pick: a press in its lower half opens the card upward. */
  height: Schema.Number,
  /** `null` while loading, and for a shell item no plugin contributed (`core:*`). */
  item: Schema.NullOr(ItemProvenance),
  loading: Schema.Boolean,
  error: Schema.String,
  /** The plan of `ui.contributions` once Explain was pressed: one line per step. */
  plan: Schema.NullOr(Schema.Array(Schema.String)),
  busy: Schema.Boolean,
})

const Model = Schema.Struct({
  outlines: Schema.Boolean,
  card: Schema.NullOr(Card),
  /** The plugin the card just disabled, until Undo or the next pick: the toast's subject. */
  undo: Schema.NullOr(Schema.Struct({ plugin: Schema.String, busy: Schema.Boolean })),
})
type Model = typeof Model.Type

export const InspectMessage = UiSchema.TaggedEnum({
  ModeRead: { outlines: Schema.Boolean },
  Picked: { regionId: Schema.String, itemId: Schema.String, x: Schema.Number, y: Schema.Number, height: Schema.Number },
  Closed: {},
  Loaded: { itemId: Schema.String, item: Schema.NullOr(ItemProvenance) },
  Failed: { message: Schema.String },
  PressedExplain: {},
  Planned: { lines: Schema.Array(Schema.String) },
  PressedHide: {},
  Hid: {},
  PressedDisable: {},
  Disabled: { plugin: Schema.String },
  PressedUndo: {},
  Restored: {},
  PressedSettings: {},
  DismissedUndo: {},
})
type InspectMessage = typeof InspectMessage.Type

const failed = (error: unknown) => Effect.succeed(InspectMessage.Failed({ message: describeError(error) }))

/** One item's provenance; a shell item (`core:*`) has none, so the card says so instead of asking. */
export class LoadProvenance extends Command.Service<LoadProvenance>()('inspect/Load', {
  args: { regionId: Schema.String, itemId: Schema.String },
  success: InspectMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ regionId, itemId }) =>
        itemId.startsWith('core:')
          ? Effect.succeed(InspectMessage.Loaded({ itemId, item: null }))
          : client.invoke(uiProvenance, { regionId, itemId }).pipe(
              Effect.map(answer => InspectMessage.Loaded({ itemId, item: answer.items[0] ?? null })),
              Effect.catch(failed),
            )
    }),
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
  args: { regionId: Schema.String, itemId: Schema.String },
  success: InspectMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ regionId, itemId }) =>
        client.invoke(inspectHide, { regionId, itemId, hidden: true }).pipe(Effect.as(InspectMessage.Hid()), Effect.catch(failed))
    }),
  )
}

/** Turns the plugin off (`plugins.disable`) or back on (`plugins.enable`, the toast's Undo). */
export class SwitchPlugin extends Command.Service<SwitchPlugin>()('inspect/Switch', {
  args: { plugin: Schema.String, on: Schema.Boolean },
  success: InspectMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ plugin, on }) =>
        client
          .invokeById(on ? 'plugins.enable' : 'plugins.disable', { id: plugin })
          .pipe(Effect.as(on ? InspectMessage.Restored() : InspectMessage.Disabled({ plugin })), Effect.catch(failed))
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

const cardPart = 'inspect-card'
const holdMillis = 500
const holdSlop = 10

/** The item under a press: the innermost `data-ui-item` and the region it sits in, never the inspector's own. */
const pickAt = (target: EventTarget | null, x: number, y: number) => {
  if (!(target instanceof Element) || target.closest(`[data-part="${cardPart}"]`) !== null) return undefined
  const item = target.closest('[data-ui-item]')
  const region = item?.parentElement?.closest('[data-ui-region]')
  const itemId = item?.getAttribute('data-ui-item')
  const regionId = region?.getAttribute('data-ui-region')
  if (itemId === null || itemId === undefined || regionId === null || regionId === undefined || itemId === 'inspect.card') return undefined
  return InspectMessage.Picked({ regionId, itemId, x, y, height: window.innerHeight })
}

/**
 * The page-wide picker: Alt+click anywhere, and while the mode is on a long press with a finger (the click that follows
 * it is swallowed, so the press opens the card instead of the button under it). Escape closes the card.
 */
const picks = (outlines: boolean) =>
  Stream.callback<InspectMessage>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        let hold: { readonly timer: ReturnType<typeof setTimeout>; readonly x: number; readonly y: number } | undefined
        let swallow = false
        const cancel = () => {
          if (hold !== undefined) clearTimeout(hold.timer)
          hold = undefined
        }
        const onClick = (event: MouseEvent) => {
          if (swallow) {
            swallow = false
            event.preventDefault()
            event.stopPropagation()
            return
          }
          if (!event.altKey) return
          const picked = pickAt(event.target, event.clientX, event.clientY)
          if (picked === undefined) return
          event.preventDefault()
          event.stopPropagation()
          Queue.offerUnsafe(queue, picked)
        }
        // An Alt press is the picker's: the control under it must not open its menu on the press before the click.
        const onAltPress = (event: MouseEvent) => {
          if (!event.altKey || pickAt(event.target, 0, 0) === undefined) return
          event.preventDefault()
          event.stopPropagation()
        }
        const onDown = (event: PointerEvent) => {
          onAltPress(event)
          if (!outlines || event.pointerType !== 'touch') return
          const target = event.target
          const { clientX: x, clientY: y } = event
          cancel()
          hold = {
            x,
            y,
            // oxlint-disable-next-line maocode/no-unscoped-timer -- a DOM listener's hold: `cancel` clears it on release, move, lift and the stream's own release.
            timer: setTimeout(() => {
              hold = undefined
              const picked = pickAt(target, x, y)
              if (picked === undefined) return
              swallow = true
              Queue.offerUnsafe(queue, picked)
            }, holdMillis),
          }
        }
        const onMove = (event: PointerEvent) => {
          if (hold !== undefined && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > holdSlop) cancel()
        }
        const onKey = (event: KeyboardEvent) => {
          if (event.key === 'Escape') Queue.offerUnsafe(queue, InspectMessage.Closed())
        }
        const onMenu = (event: Event) => {
          if (swallow) event.preventDefault()
        }
        document.addEventListener('click', onClick, true)
        document.addEventListener('pointerdown', onDown, true)
        document.addEventListener('mousedown', onAltPress, true)
        document.addEventListener('pointermove', onMove, true)
        document.addEventListener('pointerup', cancel, true)
        document.addEventListener('pointercancel', cancel, true)
        document.addEventListener('contextmenu', onMenu, true)
        document.addEventListener('keydown', onKey)
        return () => {
          cancel()
          document.removeEventListener('click', onClick, true)
          document.removeEventListener('pointerdown', onDown, true)
          document.removeEventListener('mousedown', onAltPress, true)
          document.removeEventListener('pointermove', onMove, true)
          document.removeEventListener('pointerup', cancel, true)
          document.removeEventListener('pointercancel', cancel, true)
          document.removeEventListener('contextmenu', onMenu, true)
          document.removeEventListener('keydown', onKey)
        }
      }),
      remove => Effect.sync(remove),
    ).pipe(Effect.andThen(Effect.never)),
  )

/**
 * Inspect mode's outline: every item of every region gets a thin accent hairline, drawn on the item's own boxes since
 * the region and item wrappers are `display: contents` and have none; the hovered one turns solid.
 */
const outlineSheet = `[data-ui-item]:not([data-ui-item="inspect.card"]) > :not([data-ui-item], [data-ui-region], style) {
  outline: 1px dashed color-mix(in srgb, var(--mao-color-accent) 55%, transparent);
  outline-offset: -1px;
}
[data-ui-item]:not([data-ui-item="inspect.card"]) > :not([data-ui-item], [data-ui-region], style):hover {
  outline-style: solid;
  outline-color: var(--mao-color-accent);
}`

/** The outline sheet in the page's head for as long as the mode is on: the shell's own regions are outside this island. */
const outlined = Stream.callback<InspectMessage>(() =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const sheet = document.createElement('style')
      sheet.dataset['inspectOutlines'] = ''
      sheet.textContent = outlineSheet
      document.head.append(sheet)
      return sheet
    }),
    sheet => Effect.sync(() => sheet.remove()),
  ).pipe(Effect.andThen(Effect.never)),
)

const styles = {
  card: css.class({
    position: 'fixed',
    zIndex: 60,
    boxSizing: 'border-box',
    width: '320px',
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'raised',
    fontSize: 'sm',
    left: 'var(--inspect-x)',
    top: 'var(--inspect-top)',
    bottom: 'var(--inspect-bottom)',
    maxHeight: 'calc(100dvh - 16px)',
    overflowY: 'auto',
    phone: { left: '8px', right: '8px', top: 'auto', bottom: '8px', width: 'auto' },
  }),
  head: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  title: css.class({
    flex: 1,
    minWidth: 0,
    margin: 0,
    fontSize: 'sm',
    fontWeight: 'semibold',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  }),
  path: css.class({ margin: 0, color: 'fg-subtle', fontFamily: 'mono', fontSize: 'xs', overflowWrap: 'anywhere' }),
  facts: css.class({ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 1.5, rowGap: 0.5, margin: 0 }),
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
    maxHeight: '96px',
    overflowY: 'auto',
    '& [data-current]': { color: 'accent-ink', fontWeight: 'semibold' },
  }),
  mark: css.class({ color: 'accent-ink', fontWeight: 'semibold' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5, paddingTop: 0.5 }),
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
  error: css.class({ margin: 0, color: 'danger-ink', fontSize: 'xs' }),
  toast: css.class({
    position: 'fixed',
    zIndex: 60,
    left: '50%',
    bottom: '16px',
    transform: 'translateX(-50%)',
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    paddingBlock: 1,
    paddingLeft: 1.5,
    paddingRight: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'raised',
    fontSize: 'sm',
    whiteSpace: 'nowrap',
  }),
}

const layerWord = (layer: string | null) => (layer === null ? 'unknown layer' : layer)

/** The card's place: beside the pointer, kept inside the window (a phone pins it to the bottom edge in CSS). */
const placed = (card: { readonly x: number; readonly y: number; readonly height: number }) => {
  const upward = card.y > card.height / 2
  return {
    '--inspect-x': `max(8px, min(${Math.round(card.x + 8)}px, calc(100vw - 328px)))`,
    '--inspect-top': upward ? 'auto' : `${Math.round(card.y + 8)}px`,
    '--inspect-bottom': upward ? `max(8px, ${Math.round(card.height - card.y + 8)}px)` : 'auto',
  }
}

/**
 * The plan's lines worth reading on a small card: the implementation first, then the item's own step with one step on
 * each side, numbered as `operations.explain` orders them; a gap reads `…`.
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

type H = Html.H<InspectMessage>

const fact = (h: H, term: string, ...value: ReadonlyArray<View.Content<InspectMessage>>) => [
  h.dt.class(styles.term).children(term),
  h.dd.class(styles.value).children(...value),
]

const cardView = (h: H, card: NonNullable<Model['card']>) => {
  const item = card.item
  const title = item?.title ?? (card.itemId.startsWith('core:') ? 'Shell' : card.itemId)
  const facts =
    item === null
      ? card.loading
        ? [h.p.class(styles.muted).children('Reading…')]
        : [
            h.dl
              .class(styles.facts)
              .children(
                ...fact(h, 'Plugin', h.span.class(styles.muted).children('none: the shell draws this itself')),
                ...fact(h, 'Layout', h.span.class(styles.mono).children('web.regions')),
              ),
          ]
      : [
          h.dl
            .class(styles.facts)
            .attr('data-part', 'inspect-facts')
            .children(
              ...fact(
                h,
                'Plugin',
                h.span.class(styles.mark).attr('data-inspect-plugin', item.plugin.id).children(item.plugin.id),
                h.span
                  .class(classes(styles.mono, styles.muted))
                  .children(` ${item.plugin.version ?? '?'}${item.plugin.hash === null ? '' : ` · ${item.plugin.hash.slice(0, 8)}`}`),
              ),
              ...fact(
                h,
                'State',
                h.span
                  .attr('data-inspect-state', item.plugin.on ? 'on' : 'off')
                  .children(`${item.plugin.on ? 'on' : 'off'} · ${layerWord(item.plugin.enabledBy)}`),
              ),
              ...fact(
                h,
                'From',
                h.span.class(styles.mono).children(`${item.producedBy.operation} ← ${item.producedBy.contribution ?? '?'} `),
                h.button
                  .attr('type', 'button')
                  .class(styles.link)
                  .attr('data-inspect-action', 'explain')
                  .on('click', InspectMessage.PressedExplain())
                  .children('explain'),
              ),
              ...fact(h, 'Loads', h.span.class(styles.mono).children(item.loads)),
              ...fact(
                h,
                'Layout',
                h.span.children(
                  `${item.layout.hidden ? 'hidden' : item.layout.first ? 'drawn first' : 'contribution order'} · web.regions · ${layerWord(item.layout.layer)}`,
                ),
              ),
            ),
        ]
  const button = (options: { readonly action: string; readonly label: string; readonly message: InspectMessage; readonly danger?: boolean }) =>
    h.button
      .attr('type', 'button')
      .class(options.danger === true ? buttonClasses.danger : buttonClasses.secondarySm)
      .attr('data-inspect-action', options.action)
      .attr('disabled', card.busy || card.loading ? '' : undefined)
      .on('click', options.message)
      .children(options.label)
  return h.section
    .class(classes(styles.card, phoneTargets))
    .attr('data-part', cardPart)
    .attr('role', 'dialog')
    .attr('aria-label', `Why is ${title} here?`)
    .attr('data-inspect-item', card.itemId)
    .style(placed(card))
    .children(
      h.div
        .class(styles.head)
        .children(
          h.h2.class(styles.title).children(title),
          h.button
            .attr('type', 'button')
            .class(buttonClasses.iconSm)
            .attr('aria-label', 'Close')
            .attr('data-inspect-action', 'close')
            .on('click', InspectMessage.Closed())
            .children('✕'),
        ),
      h.p.class(styles.path).children(`${card.regionId} › ${card.itemId}`),
      ...facts,
      card.plan === null
        ? null
        : h.ol
            .class(styles.plan)
            .attr('data-part', 'inspect-plan')
            .attr('aria-label', 'The plan of ui.contributions')
            .children(
              ...planWindow(card.plan, item?.producedBy.contribution ?? null).map(row =>
                h.li.attr('data-current', row.current ? '' : undefined).children(row.text),
              ),
            ),
      card.error === '' ? null : h.p.class(styles.error).attr('role', 'alert').children(card.error),
      card.loading
        ? null
        : h.div
            .class(styles.actions)
            .children(
              button({ action: 'hide', label: 'Hide this item', message: InspectMessage.PressedHide() }),
              item === null ? null : button({ action: 'disable', label: 'Disable plugin', message: InspectMessage.PressedDisable(), danger: true }),
              item === null ? null : button({ action: 'settings', label: 'Plugin settings', message: InspectMessage.PressedSettings() }),
            ),
    )
}

const Def = Html.component({ name: 'Inspector', model: Model, message: InspectMessage, events: IslandEvents })

export const InspectorNoDeps = Def.make({
  init: $ => $.set({ outlines: false, card: null, undo: null }),
  subscriptions: ({ model }) => [
    Subscription.make('mode', mode),
    Subscription.make('picks', model.outlines, picks),
    model.outlines ? Subscription.make('outlines', outlined) : false,
  ],
  update: {
    ModeRead: ($, { outlines }) => $.evolve({ outlines }),
    Picked: ($, { regionId, itemId, x, y, height }) =>
      $.evolve({ card: { regionId, itemId, x, y, height, item: null, loading: true, error: '', plan: null, busy: false } }).run(
        LoadProvenance.make({ regionId, itemId }),
      ),
    Closed: $ => ($.model.card === null ? $ : $.evolve({ card: null })),
    Loaded: ($, { itemId, item }) => {
      const card = $.model.card
      return card === null || card.itemId !== itemId ? $ : $.evolve({ card: { ...card, item, loading: false } })
    },
    Failed: ($, { message }) => {
      const card = $.model.card
      const undo = $.model.undo
      if (card === null) return undo === null ? $ : $.evolve({ undo: { ...undo, busy: false } })
      return $.evolve({ card: { ...card, loading: false, busy: false, error: message } })
    },
    PressedExplain: $ => ($.model.card === null ? $ : $.run(ExplainPlan.make())),
    Planned: ($, { lines }) => ($.model.card === null ? $ : $.evolve({ card: { ...$.model.card, plan: lines } })),
    PressedHide: $ => {
      const card = $.model.card
      if (card === null || card.busy) return $
      return $.evolve({ card: { ...card, busy: true, error: '' } }).run(HideItem.make({ regionId: card.regionId, itemId: card.itemId }))
    },
    Hid: $ => $.evolve({ card: null }),
    PressedDisable: $ => {
      const card = $.model.card
      if (card === null || card.item === null || card.busy) return $
      return $.evolve({ card: { ...card, busy: true, error: '' } }).run(SwitchPlugin.make({ plugin: card.item.plugin.id, on: false }))
    },
    Disabled: ($, { plugin }) => $.evolve({ card: null, undo: { plugin, busy: false } }),
    PressedUndo: $ => {
      const undo = $.model.undo
      if (undo === null || undo.busy) return $
      return $.evolve({ undo: { ...undo, busy: true } }).run(SwitchPlugin.make({ plugin: undo.plugin, on: true }))
    },
    Restored: $ => $.evolve({ undo: null }),
    DismissedUndo: $ => $.evolve({ undo: null }),
    PressedSettings: $ => {
      const card = $.model.card
      if (card === null || card.item === null) return $
      return $.evolve({ card: null }).emit(IslandEvents.RunCommand({ command: 'settings.section', input: { section: `plugin:${card.item.plugin.id}` } }))
    },
  },
  view: (h, model) =>
    h.div.attr('data-inspect', model.outlines ? 'on' : 'off').children(
      model.card === null ? null : cardView(h, model.card),
      model.undo === null
        ? null
        : h.div
            .class(classes(styles.toast, phoneTargets))
            .attr('role', 'status')
            .attr('data-part', 'inspect-undo')
            .children(
              h.span.children(`${model.undo.plugin} disabled`),
              h.button
                .attr('type', 'button')
                .class(buttonClasses.ghostSm)
                .attr('data-inspect-action', 'undo')
                .attr('disabled', model.undo.busy ? '' : undefined)
                .on('click', InspectMessage.PressedUndo())
                .children('Undo'),
              h.button
                .attr('type', 'button')
                .class(buttonClasses.iconSm)
                .attr('aria-label', 'Dismiss')
                .on('click', InspectMessage.DismissedUndo())
                .children('✕'),
            ),
    ),
})

export const Inspector = InspectorNoDeps.pipe(Component.provide([LoadProvenance.layer, ExplainPlan.layer, HideItem.layer, SwitchPlugin.layer]))

export default { component: Inspector, events: IslandEvents } satisfies IslandModule
