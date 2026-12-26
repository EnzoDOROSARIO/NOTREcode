import { Effect, Queue, Schema, Stream } from 'effect'

/** Where the mouse is in the viewport. */
export const PointerPoint = Schema.Struct({ x: Schema.Number, y: Schema.Number })
export type PointerPoint = typeof PointerPoint.Type

interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

const cross = (o: PointerPoint, a: PointerPoint, b: PointerPoint) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)

const inTriangle = (point: PointerPoint, a: PointerPoint, b: PointerPoint, c: PointerPoint) => {
  const turns = [cross(a, b, point), cross(b, c, point), cross(c, a, point)]
  return !(turns.some(turn => turn < 0) && turns.some(turn => turn > 0))
}

/**
 * The triangle from `from` to the two corners of the card's edge that faces it; `null` when `from` is on the card. It
 * starts one pixel further back: a browser reports a move in whole pixels and a leave in fractions, and next to `from` the
 * triangle is narrower than that rounding.
 */
const wayTo = (from: PointerPoint, card: Box): readonly [PointerPoint, PointerPoint, PointerPoint] | null => {
  if (from.x < card.left || from.x > card.right) {
    const before = from.x < card.left
    const x = before ? card.left : card.right
    return [
      { x: before ? from.x - 1 : from.x + 1, y: from.y },
      { x, y: card.top },
      { x, y: card.bottom },
    ]
  }
  if (from.y < card.top || from.y > card.bottom) {
    const above = from.y < card.top
    const y = above ? card.top : card.bottom
    return [
      { x: from.x, y: above ? from.y - 1 : from.y + 1 },
      { x: card.left, y },
      { x: card.right, y },
    ]
  }
  return null
}

/** How long a mouse that stopped short of the card still counts as on its way: two of these looks without a move. */
const stillLookMillis = 60

/**
 * The safe triangle (Amazon's menu-aim, Floating UI's `safePolygon`, Radix's grace area): from the point where the mouse
 * left an item to the two near corners of the card it opened. A mouse inside it is on its way to the card, whatever it
 * crosses. The geometry is ui-kit's own (`internal/safeArea.ts`, MIT), which its `Menu`, `Tooltip` and `PreviewCard` use
 * for the triggers they own and do not export; this one serves the cards several plain items share.
 */
export class SafeTriangle {
  static readonly holds = (options: { readonly point: PointerPoint; readonly from: PointerPoint; readonly card: Box }): boolean => {
    const { point, from, card } = options
    if (point.x >= card.left && point.x <= card.right && point.y >= card.top && point.y <= card.bottom) return true
    if (Math.abs(point.x - from.x) < 1 && Math.abs(point.y - from.y) < 1) return true
    const way = wayTo(from, card)
    return way !== null && inTriangle(point, ...way)
  }

  /**
   * Ends once the mouse gave up on `card` (the element, or its selector): `left` as it moves out of the triangle, `still` when it stopped
   * inside it. One listener and one slow look (never a timer per move), both only while a mouse travels.
   */
  static readonly gaveUp = (options: { readonly from: PointerPoint; readonly card: string | Element }): Stream.Stream<'left' | 'still'> =>
    Stream.callback<'left' | 'still'>(queue =>
      Effect.gen(function* () {
        const page = globalThis.document
        const card = (typeof options.card === 'string' ? page.querySelector(options.card) : options.card)?.getBoundingClientRect()
        if (card === undefined) {
          Queue.offerUnsafe(queue, 'left')
          return yield* Effect.never
        }
        let moves = 0
        const moved = (event: MouseEvent) => {
          moves += 1
          if (!SafeTriangle.holds({ point: { x: event.clientX, y: event.clientY }, from: options.from, card })) Queue.offerUnsafe(queue, 'left')
        }
        yield* Effect.acquireRelease(
          Effect.sync(() => page.addEventListener('mousemove', moved, { capture: true, passive: true })),
          () => Effect.sync(() => page.removeEventListener('mousemove', moved, { capture: true })),
        )
        let seen = -1
        let looks = 0
        while (looks < 2) {
          looks = seen === moves ? looks + 1 : 0
          seen = moves
          if (looks < 2) yield* Effect.sleep(stillLookMillis)
        }
        Queue.offerUnsafe(queue, 'still')
        return yield* Effect.never
      }),
    ).pipe(Stream.take(1))
}
