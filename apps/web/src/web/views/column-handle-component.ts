import { Command, Component, Mount, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Option, Queue, Schema, Stream } from 'effect'
import { documentColumnClass, documentColumnFallback } from '@notrecode/web-plugin/document-column'
import { PanelUrl } from '@notrecode/web-plugin/url-state'
import { css } from '../design/css.ts'
import { DocumentWidth } from '../document-width.ts'
import { KernelClient } from '../kernel-client.ts'
import { PageUrl } from '../url-state.ts'
import { followWebSettings } from '../web-settings.ts'

/**
 * The one width handle of the page (DSH's width handle, generalized): a separator on a centred column's left edge, drawn
 * while the pointer is near it. Drag it (the column is centred, so its width is twice the pointer's distance from the
 * centre), nudge it with the arrow keys, or double-click it (or press Home) to go back to the default.
 *
 * Two things use it. The thread panel's conversation column (`thread/thread-panel-part.ts`) keeps its own width and
 * reports moves. A panel page (`DocumentColumn`, below) draws it for every page that carries the shared
 * `documentColumnClass` marker: it applies `web.documentWidth` for the panel's kind, keeps a dragged width in the
 * panel's own URL state (two panels of one kind differ, plugin rule 7), and a double-click goes back to the setting.
 */

/** The element whose centre and width the pointer drags against; the column is centred in it. */
const ColumnHandleProps = Schema.Struct({
  id: Schema.String,
  width: Schema.Number,
  min: Schema.Number,
  max: Schema.Number,
  /** The element the centred column sits in: `[data-thread-panel]` or the dock body (`[data-wb-body]`). */
  scope: Schema.String,
  /** Inside `scope`, the box the column is centred in when it is not the scope itself (`null`: the scope). */
  track: Schema.NullOr(Schema.String),
  label: Schema.String,
  tip: Schema.String,
})

const ColumnHandleMessage = UiSchema.TaggedEnum({ Resized: { width: Schema.NullOr(Schema.Number) } })

/** The width the reader asked for (the panel clamps it), or `null` for the default. */
const ColumnHandleEvents = UiSchema.TaggedEnum({ Resized: { width: Schema.NullOr(Schema.Number) } })

/**
 * The pointer is watched on the window once pressed, so a drag that leaves the strip keeps resizing until it is
 * released. `widest` caps a drag in a panel whose box a test (or a not-yet-laid-out pane) measures as nothing.
 */
const DragColumn = Mount.makeStream(
  'DragColumn',
  { args: { scope: Schema.String, track: Schema.NullOr(Schema.String), widest: Schema.Number } },
  (handle: HTMLElement, args) =>
    Stream.callback<number>(queue =>
      Effect.gen(function* () {
        const onDown = (down: PointerEvent) => {
          const scope = handle.closest(args.scope)
          if (scope === null) return
          down.preventDefault()
          // A page inside a column of its own (Settings' section beside its list) is centred in that column, not the panel.
          const box = (args.track === null ? scope : (scope.querySelector(args.track) ?? scope)).getBoundingClientRect()
          const centre = box.left + box.width / 2
          const onMove = (move: PointerEvent) =>
            Queue.offerUnsafe(queue, Math.round(Math.min(box.width > 0 ? box.width : args.widest, 2 * Math.abs(move.clientX - centre))))
          const onUp = () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
          }
          window.addEventListener('pointermove', onMove)
          window.addEventListener('pointerup', onUp)
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            handle.addEventListener('pointerdown', onDown)
            // The drag is live: what a scene waits on instead of a timer.
            handle.setAttribute('data-drag', 'ready')
          }),
          () =>
            Effect.sync(() => {
              handle.removeEventListener('pointerdown', onDown)
              handle.removeAttribute('data-drag')
            }),
        )
        return yield* Effect.never
      }),
    ),
)

const styles = {
  // A strip wider than its line, so it is easy to hit; the line shows only while the pointer is on the strip. The strip
  // is the line's hover group: YumCSS cannot yet nest `&::after` under `_hover` (it writes an empty `:is()`).
  handle: css.class({
    position: 'absolute',
    inset: 0,
    cursor: 'col-resize',
    touchAction: 'none',
    borderRadius: 'sm',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
  line: css.class({
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: '11px',
    width: '2px',
    borderRadius: 'full',
    backgroundColor: 'transparent',
    pointerEvents: 'none',
    transitionProperty: 'background-color',
    transitionDuration: 'fast',
    _groupHover: { backgroundColor: 'border-strong' },
  }),
  // A page's strip: where the column's left edge is, between the panel's edges. A phone and a narrow pane fill their
  // width, so there is nothing to drag there.
  page: css.class({
    position: 'absolute',
    top: '12px',
    bottom: '12px',
    width: '24px',
    zIndex: 1,
    phone: { display: 'none' },
    paneCompact: { display: 'none' },
  }),
}

const ColumnHandleDef = Html.component({
  name: 'ColumnHandle',
  props: ColumnHandleProps,
  model: Schema.Struct({}),
  message: ColumnHandleMessage,
  events: ColumnHandleEvents,
})

export const ColumnHandle = ColumnHandleDef.make({
  init: $ => $.set({}),
  update: {
    Resized: ($, { width }) => $.emit(ColumnHandleEvents.Resized({ width })),
  },
  view: h =>
    h.div
      .attr('id', h.props.id)
      .class(`${styles.handle} group`)
      .attr('data-part', 'column-handle')
      .attr('role', 'separator')
      .attr('aria-orientation', 'vertical')
      .attr('aria-label', h.props.label)
      .attr('aria-valuemin', String(h.props.min))
      .attr('aria-valuemax', String(h.props.max))
      .attr('aria-valuenow', String(h.props.width))
      .attr('tabindex', '0')
      .attr('data-tip', h.props.tip)
      .onMount(DragColumn({ scope: h.props.scope, track: h.props.track, widest: h.props.max }).pipe(Mount.map(width => ColumnHandleMessage.Resized({ width }))))
      .children(h.span.class(styles.line).attr('data-part', 'column-line').attr('aria-hidden', 'true'))
      .on('dblclick', ColumnHandleMessage.Resized({ width: null }))
      .on(
        'keydown',
        ({ key, shift }) => {
          // Arrows move the left edge (left widens the centred column), Shift further; Home goes back to the default.
          const step = shift ? 64 : 32
          if (key === 'Home') return ColumnHandleMessage.Resized({ width: null })
          if (key === 'ArrowLeft') return ColumnHandleMessage.Resized({ width: h.props.width + step })
          if (key === 'ArrowRight') return ColumnHandleMessage.Resized({ width: h.props.width - step })
          return undefined
        },
        { preventDefault: true },
      ),
})

/** A panel page's width in the address bar: the plugin name it rides under, and the field. */
const DocumentWidthUrl = PanelUrl.make({ plugin: 'web', fields: { width: Schema.NumberFromString }, defaults: { width: 0 } })

/** The width one panel's page was dragged to (`p.web.<panel>.width`), or `null` when it follows the setting. */
export const documentWidthOverride = (options: { readonly instance: string; readonly search: string }): number | null => {
  const width = DocumentWidthUrl.decode({ instance: options.instance, search: options.search }).width
  return width > 0 ? DocumentWidth.clamp(width) : null
}

/** The address-bar patch writing one panel's width; `0` (how `PanelUrl` spells a default) removes it. */
export const documentWidthPatch = (options: { readonly instance: string; readonly width: number | null }) =>
  DocumentWidthUrl.patch({ instance: options.instance, values: { width: options.width ?? 0 } })

const DocumentColumnProps = Schema.Struct({ panel: Schema.String, kind: Schema.String })
const DocumentColumnMessage = UiSchema.TaggedEnum({
  Resized: { width: Schema.NullOr(Schema.Number) },
  /** A page column appeared under this panel: its own default width, measured before the handle set one. */
  Measured: { fallback: Schema.Number },
  /** The address bar moved (Back or Forward): this panel's own width is what it names now. */
  ReceivedUrl: { override: Schema.NullOr(Schema.Number) },
  /** `web.documentWidth` for this panel's kind. */
  ReceivedSetting: { setting: Schema.NullOr(Schema.Number) },
})
const DocumentColumnModel = Schema.Struct({
  /** The panel's page was found (an island's chunk may still be loading when this draws). */
  usable: Schema.Boolean,
  /** The page's own default width, measured from the page class. */
  fallback: Schema.NullOr(Schema.Number),
  /** The width this panel was dragged to, from its own URL parameter. */
  override: Schema.NullOr(Schema.Number),
  /** The width `web.documentWidth` gives this panel's kind. */
  setting: Schema.NullOr(Schema.Number),
})

/** A page whose class default cannot be read: the panel page's own default. */
const defaultPageWidth = 1200

/** The dock body a panel page is drawn in: the handle's positioning box and the scroll container. */
const hostOf = (node: HTMLElement): HTMLElement | null => {
  const host = node.closest('[data-wb-body]')
  return host instanceof HTMLElement ? host : null
}

const columnOf = (node: HTMLElement): HTMLElement | null => {
  const host = hostOf(node)
  if (host === null) return null
  // The view's own page first (it keeps the width its class gives it), else the shell's column around a view that
  // brought none (`PanelKind.pageColumn`): a panel with no page class still gets one, with no wiring of its own.
  const column = host.querySelector(`.${documentColumnClass}`) ?? host.querySelector(`[${documentColumnFallback}]`)
  return column instanceof HTMLElement ? column : null
}

/** The width the page carries, while the handle has one written on it (not a class default to measure). */
const appliedWidthKey = 'notreDocumentWidth'

/** The page's own default width, read from its class before the handle wrote one on it. */
const measureColumn = (column: HTMLElement): number => {
  const applied = column.dataset[appliedWidthKey]
  if (applied !== undefined) column.style.removeProperty('max-width')
  const maxWidth = Number.parseFloat(getComputedStyle(column).maxWidth)
  if (applied !== undefined) column.style.maxWidth = `${applied}px`
  return Number.isFinite(maxWidth) && maxWidth > 0 ? Math.round(maxWidth) : defaultPageWidth
}

/** Puts the handle strip just outside the page's left edge, wherever the page's column starts. */
const placeHandle = (node: HTMLElement, column: HTMLElement): void => {
  const host = hostOf(node)
  if (host === null) return
  const page = column.getBoundingClientRect()
  const wrapper = host.getBoundingClientRect()
  node.style.left = `${Math.max(0, Math.round(page.left - wrapper.left) - 24)}px`
}

/** Writes the page's width on it (the class default holds when there is none to write). */
const paintColumn = (column: HTMLElement, width: number | null): void => {
  if (width === null) {
    column.style.removeProperty('max-width')
    delete column.dataset[appliedWidthKey]
    return
  }
  column.style.maxWidth = `${width}px`
  column.dataset[appliedWidthKey] = String(width)
}

/**
 * The one mount of a panel page's handle: finds the page (now, or once its lazy island drew it, and again after a retarget),
 * measures its own default, and writes the width the setting and the panel's drag ask for on it.
 */
const DocumentColumnMount = Mount.makeStream('DocumentColumnWidth', { args: { width: Schema.NullOr(Schema.Number) } }, (node: HTMLElement, args, changes) =>
  Stream.callback<typeof DocumentColumnMessage.Type>(queue =>
    Effect.gen(function* () {
      // The mount runs before the component's own node is inserted in the page: wait for it, then find the panel's host.
      while (!node.isConnected) yield* Effect.yieldNow
      const host = hostOf(node)
      if (host === null) return yield* Effect.never
      let width = args.width
      let seen: HTMLElement | null = null
      const check = () => {
        const column = columnOf(node)
        if (column === null) return
        // The shell's own column only holds a page whose view brought none: over a view that brought its own page it
        // must not cap the width the handle writes on that page (a page wider than the column would stay clipped).
        const fallback = host.querySelector(`[${documentColumnFallback}]`)
        if (fallback instanceof HTMLElement) fallback.style.maxWidth = column === fallback ? '' : 'none'
        // A page that just appeared has its own default still: measuring it before the width is written keeps a reset
        // going back to the class's width, not to the last drag.
        if (column !== seen) {
          seen = column
          // The column the page centres in: for a page beside another one (Settings' section) that is not the panel.
          column.parentElement?.setAttribute('data-document-column-track', '')
          Queue.offerUnsafe(queue, DocumentColumnMessage.Measured({ fallback: measureColumn(column) }))
        }
        paintColumn(column, width)
        placeHandle(node, column)
      }
      check()
      const observer = new MutationObserver(check)
      observer.observe(host, { childList: true, subtree: true })
      yield* Effect.acquireRelease(
        Effect.sync(() => observer),
        found => Effect.sync(() => found.disconnect()),
      )
      yield* changes.pipe(
        Stream.drop(1),
        Stream.runForEach(next =>
          Effect.sync(() => {
            width = next.width
            check()
          }),
        ),
      )
      return yield* Effect.never
    }),
  ),
)

/** Writes the panel's own width to the address bar (a default removes it). */
const WriteWidth = Command.make('DocumentColumnWidth', { args: { panel: Schema.String, width: Schema.NullOr(Schema.Number) } }, ({ panel, width }) =>
  Effect.sync(() => PageUrl.write(documentWidthPatch({ instance: panel, width }))).pipe(Effect.as(Component.noop)),
)

/**
 * One panel page's width: the marker's page under the dock body, the setting for this panel's kind, and the width this
 * panel was dragged to. The shell draws it beside every panel body's own content; a panel with no page (a terminal, a
 * thread) finds no marker and shows no handle.
 */
const DocumentColumnDef = Html.component({
  name: 'DocumentColumn',
  props: DocumentColumnProps,
  model: DocumentColumnModel,
  message: DocumentColumnMessage,
})

export const DocumentColumn = DocumentColumnDef.make({
  init: $ =>
    $.set({
      usable: false,
      fallback: null,
      setting: null,
      override: documentWidthOverride({ instance: $.props.panel, search: PageUrl.search() }),
    }),
  subscriptions: $ => [
    Subscription.make('document-width-url', true, () =>
      PageUrl.changes.pipe(
        Stream.map(() => DocumentColumnMessage.ReceivedUrl({ override: documentWidthOverride({ instance: $.props.panel, search: PageUrl.search() }) })),
      ),
    ),
    // The setting is the page's default: followed here, so the shell page carries no map of widths.
    Subscription.make('document-width-setting', $.props.kind, kind =>
      Stream.unwrap(
        Effect.map(Effect.serviceOption(KernelClient), found =>
          Option.match(found, {
            onNone: () => Stream.empty,
            onSome: client =>
              followWebSettings([DocumentWidth.key]).pipe(
                Stream.provideService(KernelClient, client),
                Stream.map(([value]) => DocumentColumnMessage.ReceivedSetting({ setting: DocumentWidth.settingOf(value, kind) })),
              ),
          }),
        ),
      ),
    ),
  ],
  update: {
    Resized: ($, { width }) => {
      const override = width === null ? null : DocumentWidth.clamp(width)
      return $.evolve({ override }).run(WriteWidth.make({ panel: $.props.panel, width: override }))
    },
    Measured: ($, { fallback }) => $.evolve({ usable: true, fallback }),
    ReceivedUrl: ($, { override }) => $.evolve({ override }),
    ReceivedSetting: ($, { setting }) => $.evolve({ setting }),
  },
  view: (h, model) => {
    const width = DocumentWidth.effective({ setting: model.setting, override: model.override, fallback: model.fallback })
    const active = model.usable && width !== null
    return h.div
      .class(styles.page)
      .attr('data-part', 'document-column-handle-host')
      .onMount(DocumentColumnMount({ width }))
      .children(
        active
          ? ColumnHandle(h, {
              props: {
                id: `document-column-handle-${h.props.panel}`,
                width,
                min: DocumentWidth.min,
                max: DocumentWidth.max,
                scope: '[data-wb-body]',
                track: '[data-document-column-track]',
                label: 'Panel width',
                tip: 'Drag to widen or narrow this panel; double-click to reset it',
              },
              onEmit: event => DocumentColumnMessage.Resized({ width: event.width }),
            })
          : null,
      )
  },
})
