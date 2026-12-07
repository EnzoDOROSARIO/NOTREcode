import { Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Queue, Schema, Stream } from 'effect'
import { css } from '../design/css.ts'

/**
 * Settings' width handles, between the section list and the shown section and on that section's right edge, as
 * `views/column-handle-component.ts` draws the conversation's: the pointer is watched on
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
