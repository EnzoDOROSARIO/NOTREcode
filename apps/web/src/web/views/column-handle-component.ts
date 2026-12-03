import { Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Queue, Schema, Stream } from 'effect'
import { css } from '../design/css.ts'

/**
 * DSH's width handle as a lazy component: a separator on the conversation column's right edge. Drag it (the column is
 * centred, so its width is twice the pointer's distance from the panel's centre), nudge it with the arrow keys, or
 * double-click it (or press Home) to go back to the default. The thread panel keeps the width; this reports moves.
 */

const ColumnHandleProps = Schema.Struct({ id: Schema.String, width: Schema.Number, min: Schema.Number, max: Schema.Number })

const ColumnHandleMessage = UiSchema.TaggedEnum({ Resized: { width: Schema.NullOr(Schema.Number) } })

/** The width the reader asked for (the panel clamps it), or `null` for the default. */
const ColumnHandleEvents = UiSchema.TaggedEnum({ Resized: { width: Schema.NullOr(Schema.Number) } })

/** The pointer is captured, so a drag that leaves the handle keeps resizing until it is released. */
const DragColumn = Mount.makeStream('DragColumn', { args: {} }, (handle: HTMLElement) =>
  Stream.callback<number>(queue =>
    Effect.gen(function* () {
      const onDown = (down: PointerEvent) => {
        const panel = handle.closest('[data-thread-panel]')
        if (panel === null) return
        down.preventDefault()
        handle.setPointerCapture(down.pointerId)
        const box = panel.getBoundingClientRect()
        const centre = box.left + box.width / 2
        const onMove = (move: PointerEvent) => Queue.offerUnsafe(queue, Math.min(box.width, 2 * Math.abs(move.clientX - centre)))
        const onUp = () => {
          handle.removeEventListener('pointermove', onMove)
          handle.removeEventListener('pointerup', onUp)
        }
        handle.addEventListener('pointermove', onMove)
        handle.addEventListener('pointerup', onUp)
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => handle.addEventListener('pointerdown', onDown)),
        () => Effect.sync(() => handle.removeEventListener('pointerdown', onDown)),
      )
      return yield* Effect.never
    }),
  ),
)

const styles = {
  // A strip wider than its line, so it is easy to hit; the line shows on hover and focus.
  handle: css.class({
    position: 'absolute',
    inset: 0,
    cursor: 'col-resize',
    touchAction: 'none',
    '&::after': {
      content: '""',
      position: 'absolute',
      top: 'calc(50% - 20px)',
      bottom: 'calc(50% - 20px)',
      left: '4px',
      width: '4px',
      borderRadius: 'full',
      backgroundColor: 'transparent',
      transitionProperty: 'background-color, top, bottom',
      transitionDuration: 'fast',
    },
    // DSH's edge is found before it is grabbed: a grip shows while the pointer is anywhere on the thread, and the whole
    // edge lights once it is on the handle itself.
    _groupHover: { '&::after': { backgroundColor: 'border-strong' } },
    _hover: { '&::after': { top: 0, bottom: 0, backgroundColor: 'fg-subtle' } },
    borderRadius: 'sm',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', '&::after': { backgroundColor: 'focus' } },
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
      .class(styles.handle)
      .attr('data-part', 'column-handle')
      .attr('role', 'separator')
      .attr('aria-orientation', 'vertical')
      .attr('aria-label', 'Conversation width')
      .attr('aria-valuemin', String(h.props.min))
      .attr('aria-valuemax', String(h.props.max))
      .attr('aria-valuenow', String(h.props.width))
      .attr('tabindex', '0')
      .attr('title', 'Drag to resize the conversation; double-click to reset')
      .onMount(DragColumn({}).pipe(Mount.map(width => ColumnHandleMessage.Resized({ width }))))
      .on('dblclick', ColumnHandleMessage.Resized({ width: null }))
      .on(
        'keydown',
        ({ key }) => {
          // Arrows move the edge 32 px; Home goes back to the default width.
          if (key === 'Home') return ColumnHandleMessage.Resized({ width: null })
          if (key === 'ArrowRight') return ColumnHandleMessage.Resized({ width: h.props.width + 32 })
          if (key === 'ArrowLeft') return ColumnHandleMessage.Resized({ width: h.props.width - 32 })
          return undefined
        },
        { preventDefault: true },
      ),
})
