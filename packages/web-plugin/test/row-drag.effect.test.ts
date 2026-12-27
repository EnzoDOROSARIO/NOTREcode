// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Queue, Stream } from 'effect'
import { RowDrags, type RowDrag } from '../src/row-drag.ts'

/**
 * The row drag every list shares (the message queue's handle, generalized): pointer events, so a mouse, a pen and a
 * finger drag alike; the rows say where the carried one would land; Escape cancels a drag and stops the window around the
 * list from hearing it; and a drag whose list goes away leaves no listener behind.
 */

const ids = ['a', 'b', 'c']

/** Three rows with a grip each, each row's box 40 px high at `i * 40`: the boxes the landing reads. */
const listOf = () => {
  const list = document.createElement('ul')
  list.innerHTML = ids.map(id => `<li data-row="${id}"><span data-grip=""></span>${id}</li>`).join('')
  for (const [index, row] of Array.from(list.querySelectorAll<HTMLElement>('[data-row]')).entries()) {
    row.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: index * 40, width: 200, height: 40 })
    const grip = row.querySelector<HTMLElement>('[data-grip]')
    // happy-dom has no pointer capture: the drag asks the grip it starts from to take the pointer.
    if (grip !== null && typeof grip.setPointerCapture !== 'function') grip.setPointerCapture = () => undefined
  }
  document.body.append(list)
  return list
}

const gripOf = (list: HTMLElement, index: number) => list.querySelectorAll<HTMLElement>('[data-grip]')[index] ?? list

/** The drag of `list` running in the background, its reports taken one by one from a Queue. */
const watching = (list: HTMLElement) =>
  Effect.gen(function* () {
    const heard = yield* Queue.unbounded<RowDrag>()
    yield* RowDrags.watch(list, { row: 'data-row', grip: 'data-grip' }).pipe(
      Stream.tap(drag => Queue.offer(heard, drag)),
      Stream.runDrain,
      Effect.forkScoped,
    )
    // The list watches for presses once the forked stream has started.
    yield* Effect.yieldNow

    return heard
  })

/** A press, a move or a release of the one pointer this list sees. */
const pointer = (target: EventTarget, type: 'pointerdown' | 'pointermove' | 'pointerup', init: PointerEventInit = {}) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, button: 0, ...init }))

const escape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })

/** Rows laid out from explicit boxes: a grid or a list whose geometry the landing reads. */
const gridOf = (
  boxes: ReadonlyArray<{ readonly id: string; readonly x: number; readonly y: number; readonly width?: number; readonly height?: number }>,
) => {
  const list = document.createElement('ul')
  list.innerHTML = boxes.map(({ id }) => `<li data-row="${id}"><span data-grip=""></span>${id}</li>`).join('')
  for (const [index, row] of Array.from(list.querySelectorAll<HTMLElement>('[data-row]')).entries()) {
    const box = boxes[index] ?? { id: '', x: 0, y: 0 }
    row.getBoundingClientRect = () => DOMRect.fromRect({ x: box.x, y: box.y, width: box.width ?? 100, height: box.height ?? 40 })
    const grip = row.querySelector<HTMLElement>('[data-grip]')
    if (grip !== null && typeof grip.setPointerCapture !== 'function') grip.setPointerCapture = () => undefined
  }
  document.body.append(list)
  return list
}

describe('a row drag', () => {
  it.effect('a drag below the last row reports the landing it changed to and drops the row there', () =>
    Effect.gen(function* () {
      const list = listOf()
      const heard = yield* watching(list)
      pointer(gripOf(list, 0), 'pointerdown', { clientY: 10 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 0 })
      // The middles of both other rows are above the pointer, so the row would land after the last one.
      pointer(window, 'pointermove', { clientY: 130 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 2 })
      pointer(window, 'pointerup', { clientY: 130 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Drop', id: 'a', index: 2 })
    }),
  )

  it.effect('Escape cancels a drag, the window around the list does not hear it, and the release after it reports nothing', () =>
    Effect.gen(function* () {
      const list = listOf()
      const heard = yield* watching(list)
      pointer(gripOf(list, 0), 'pointerdown', { clientY: 10 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 0 })
      // A dialog or a panel around the list listens on the window too: the drag's Escape must not close it.
      let heardAround = 0
      const around = () => {
        heardAround += 1
      }
      window.addEventListener('keydown', around, true)
      const pressed = escape()
      window.dispatchEvent(pressed)
      window.removeEventListener('keydown', around, true)
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Cancel' })
      assert.isTrue(pressed.defaultPrevented)
      assert.strictEqual(heardAround, 0)
      pointer(window, 'pointerup')
      assert.strictEqual(yield* Queue.size(heard), 0)
    }),
  )

  it.effect('a right button, a second pointer and a press beside the grip start no drag', () =>
    Effect.gen(function* () {
      const list = listOf()
      const heard = yield* watching(list)
      pointer(gripOf(list, 0), 'pointerdown', { button: 2 })
      pointer(gripOf(list, 0), 'pointerdown', { isPrimary: false })
      pointer(list.querySelectorAll('[data-row]')[0] ?? list, 'pointerdown', { clientY: 10 })
      assert.strictEqual(yield* Queue.size(heard), 0)
    }),
  )

  it.effect('a drag whose stream closes leaves no listener behind: a following Escape is not prevented', () =>
    Effect.gen(function* () {
      const list = listOf()
      const heard = yield* Queue.unbounded<RowDrag>()
      const running = yield* RowDrags.watch(list, { row: 'data-row', grip: 'data-grip' }).pipe(
        Stream.tap(drag => Queue.offer(heard, drag)),
        Stream.runDrain,
        Effect.forkScoped,
      )
      yield* Effect.yieldNow
      pointer(gripOf(list, 0), 'pointerdown', { clientY: 10 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 0 })
      yield* Fiber.interrupt(running)
      const pressed = escape()
      window.dispatchEvent(pressed)
      assert.isFalse(pressed.defaultPrevented)
      assert.strictEqual(yield* Queue.size(heard), 0)
    }),
  )
})

describe('where a row lands', () => {
  it('puts the row taken out back at the landing of the list without it', () => {
    const rows = ['a', 'b', 'c']
    const placed = (from: number, index: number) => RowDrags.placed(rows, from, index).join('')
    assert.deepStrictEqual([placed(0, 2), placed(2, 0), placed(1, 1), placed(0, 0)], ['bca', 'cab', 'abc', 'abc'])
    // A row the list does not hold stays where it is.
    assert.strictEqual(RowDrags.placed(rows, 3, 0), rows)
    assert.strictEqual(RowDrags.placed(rows, -1, 0), rows)
  })

  it('draws the line on the row the landing names, and nowhere else', () => {
    const lines = (from: number, over: number) => [0, 1, 2].map(row => RowDrags.edge({ from, over, row }))
    // Dragging the first row past the last one: the line goes under it, which is where the row would land.
    assert.deepStrictEqual(lines(0, 2), [undefined, undefined, 'after'])
    assert.deepStrictEqual(lines(0, 1), [undefined, 'after', undefined])
    assert.deepStrictEqual(lines(2, 0), ['before', undefined, undefined])
    // A row that would land where it already is shows no line at all.
    assert.deepStrictEqual(lines(1, 1), [undefined, undefined, undefined])
  })
})

describe('where a row lands in a grid', () => {
  it.effect('reads a two-column grid by x beside a row and keeps the carried row in its place', () =>
    Effect.gen(function* () {
      const list = gridOf([
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 120, y: 0 },
        { id: 'c', x: 0, y: 60 },
        { id: 'd', x: 120, y: 60 },
        { id: 'e', x: 0, y: 120 },
        { id: 'f', x: 120, y: 120 },
      ])
      const heard = yield* watching(list)
      // Over the carried row's lower half: b is still beside it, so only its x middle counts.
      pointer(gripOf(list, 0), 'pointerdown', { clientX: 90, clientY: 30 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 0 })
      // Lower half of the middle line, left of c's middle: only b above counts.
      pointer(window, 'pointermove', { clientX: 40, clientY: 90 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 1 })
      // Right of c's middle: b and c count, d is still ahead.
      pointer(window, 'pointermove', { clientX: 90, clientY: 90 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 2 })
      // Right of d's middle: all of the middle line landed before the pointer.
      pointer(window, 'pointermove', { clientX: 190, clientY: 90 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 3 })
      // In the gap between the columns, upper half: b and c count, d does not.
      pointer(window, 'pointermove', { clientX: 110, clientY: 70 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 2 })
      // In the last line, right of e's middle: b, c, d, e count, f stays ahead.
      pointer(window, 'pointermove', { clientX: 90, clientY: 130 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 4 })
      // Past f's x middle: every other row is before the pointer.
      pointer(window, 'pointermove', { clientX: 190, clientY: 130 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 5 })
    }),
  )

  it.effect('counts an odd last row alone in its line by y, ignoring x', () =>
    Effect.gen(function* () {
      const list = gridOf([
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 120, y: 0 },
        { id: 'c', x: 0, y: 60 },
        { id: 'd', x: 120, y: 60 },
        { id: 'e', x: 0, y: 120 },
      ])
      const heard = yield* watching(list)
      pointer(gripOf(list, 0), 'pointerdown', { clientX: 10, clientY: 10 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 0 })
      // Upper half of e, far to its right: e alone in its line is not past its y middle.
      pointer(window, 'pointermove', { clientX: 190, clientY: 130 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 3 })
      // Lower half of e: it counts by y even at the same x.
      pointer(window, 'pointermove', { clientX: 190, clientY: 150 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 4 })
    }),
  )

  it.effect('does not treat overlapping rows of one column as beside each other', () =>
    Effect.gen(function* () {
      const list = gridOf([
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 0, y: 39 },
        { id: 'c', x: 0, y: 78 },
      ])
      const heard = yield* watching(list)
      // Far right, upper half of b: it overlaps a vertically by 1 px but shares its column, so it goes by y and stays
      // ahead; releasing there drops at 0.
      pointer(gripOf(list, 0), 'pointerdown', { clientX: 99, clientY: 10 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 0 })
      pointer(window, 'pointermove', { clientX: 99, clientY: 45 })
      pointer(window, 'pointerup', { clientX: 99, clientY: 45 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Drop', id: 'a', index: 0 })
      // Far left, lower half of b: still only the shared column's y middle counts, so it lands after b.
      pointer(gripOf(list, 0), 'pointerdown', { clientX: 1, clientY: 10 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 0 })
      pointer(window, 'pointermove', { clientX: 1, clientY: 70 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 1 })
      pointer(window, 'pointerup', { clientX: 1, clientY: 70 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Drop', id: 'a', index: 1 })
    }),
  )

  it.effect('keeps a one-column list’s answers above, between and below its rows', () =>
    Effect.gen(function* () {
      const list = gridOf([
        { id: 'a', x: 0, y: 0 },
        { id: 'b', x: 0, y: 60 },
        { id: 'c', x: 0, y: 120 },
      ])
      const heard = yield* watching(list)
      pointer(gripOf(list, 0), 'pointerdown', { clientX: 99, clientY: 10 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 0 })
      // Above b and c: nothing lands before the pointer, however far right x is.
      pointer(window, 'pointermove', { clientX: 99, clientY: 70 })
      assert.strictEqual(yield* Queue.size(heard), 0)
      // Past b's middle: b lands before the pointer.
      pointer(window, 'pointermove', { clientX: 0, clientY: 90 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 1 })
      // Between b and c: still only b.
      pointer(window, 'pointermove', { clientX: 99, clientY: 110 })
      assert.strictEqual(yield* Queue.size(heard), 0)
      // Past c's middle: both land before the pointer.
      pointer(window, 'pointermove', { clientX: 0, clientY: 150 })
      assert.deepStrictEqual(yield* Queue.take(heard), { _tag: 'Over', id: 'a', index: 2 })
    }),
  )
})

describe('where a row stands after a drop', () => {
  it('moves the carried row to the landing and the rows between it by one place', () => {
    // `follows(index, from, to)`: the place the row at `index` takes once `from` landed on `to`.
    assert.strictEqual(RowDrags.follows(0, 0, 2), 2, 'the row carried is where it landed')
    assert.strictEqual(RowDrags.follows(1, 0, 2), 0, 'the row it passed moves up one')
    assert.strictEqual(RowDrags.follows(2, 0, 2), 1)
    assert.strictEqual(RowDrags.follows(0, 2, 0), 1, 'a drop above moves the rows it passed down one')
    assert.strictEqual(RowDrags.follows(1, 2, 0), 2)
    assert.strictEqual(RowDrags.follows(2, 2, 0), 0)
  })

  it('leaves a row where it is when the drop does not pass it, or lands where it stood', () => {
    assert.strictEqual(RowDrags.follows(0, 0, 0), 0, 'a row dropped where it stood')
    assert.strictEqual(RowDrags.follows(1, 0, 1), 0, 'dropped just below it, the row above takes its place')
    assert.strictEqual(RowDrags.follows(2, 0, 1), 2, 'a row the drop does not reach keeps its place')
    assert.strictEqual(RowDrags.follows(0, 2, 1), 0, 'a drop just above the row that stood first')
  })
})
