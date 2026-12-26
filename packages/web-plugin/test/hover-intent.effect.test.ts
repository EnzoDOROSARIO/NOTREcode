import { assert, describe, it } from '@effect/vitest'
import { Effect, Stream } from 'effect'
import { hoverIntent } from '../src/hover-intent.ts'
import { SafeTriangle } from '../src/safe-triangle.ts'

describe('hover intent', () => {
  it.effect('a rest opens the card only once its chunk is in, so the sidebar and status bar load it on first hover', () =>
    Effect.gen(function* () {
      assert.isUndefined(hoverIntent.previewCard(), 'nothing loads the card before a rest')
      const [rest] = hoverIntent.subscriptions({
        key: 'row',
        state: hoverIntent.pointed(hoverIntent.idle, 't1'),
        card: '#card',
        rested: id => id,
        closed: () => '',
        restMillis: 0,
      })
      assert.isNotFalse(rest)
      const rested = yield* Stream.runCollect(rest.stream)
      assert.deepStrictEqual(rested, ['t1'])
      assert.isDefined(hoverIntent.previewCard(), 'the rested card can draw')
    }),
  )

  const open = hoverIntent.focused('a')
  const at = { x: 100, y: 10 }
  const running = (state: typeof open) =>
    hoverIntent
      .subscriptions({ key: 'row', state, card: '#card', rested: id => id, closed: () => '' })
      .flatMap((subscription, index) => (subscription === false ? [] : [['rest', 'linger', 'aim', 'off'][index]]))

  it('an item crossed on the way to the card does not take it; giving up on the card for that item does', () => {
    const crossing = hoverIntent.pointed(hoverIntent.left(open, 'a', at), 'b')
    assert.deepStrictEqual(crossing, { pointing: 'b', open: 'a', from: at })
    assert.deepStrictEqual(running(crossing), ['aim'])
    assert.deepStrictEqual(hoverIntent.left(crossing, 'b', { x: 90, y: 20 }), { pointing: '', open: 'a', from: at }, 'the way still starts at the open item')
    assert.deepStrictEqual(hoverIntent.pointed(crossing, 'a'), open, 'the card, or its own item, ends the way')
    assert.deepStrictEqual(hoverIntent.rested(crossing, 'b'), hoverIntent.focused('b'))
  })

  it('keyboard focus has no way to travel: it lingers after a blur and moves at once', () => {
    const blurred = hoverIntent.left(open, 'a')
    assert.deepStrictEqual(running(blurred), ['linger'])
    assert.deepStrictEqual(hoverIntent.pointed(blurred, 'b'), hoverIntent.focused('b'))
    assert.deepStrictEqual(running(open), [], 'a mouse at rest on the open item costs nothing')
  })
})

describe('the safe triangle', () => {
  const card = { left: 0, top: 0, right: 80, bottom: 200 }
  const from = { x: 100, y: 10 }

  it('holds on the card and on every straight way to its near edge, on each side', () => {
    assert.isTrue(SafeTriangle.holds({ point: { x: 40, y: 100 }, from, card }))
    assert.isTrue(SafeTriangle.holds({ point: { x: 90, y: 100 }, from, card }))
    assert.isTrue(SafeTriangle.holds({ point: { x: -10, y: 100 }, from: { x: -20, y: 10 }, card }))
    assert.isTrue(SafeTriangle.holds({ point: { x: 40, y: 210 }, from: { x: 40, y: 220 }, card }))
    assert.isTrue(SafeTriangle.holds({ point: { x: 40, y: -10 }, from: { x: 40, y: -20 }, card }))
  })

  it('holds a straight way whose moves come in whole pixels, from a point left at a fraction of one', () => {
    const box = { left: 100, right: 250, top: 100, bottom: 200 }
    const ways = [
      { left: { x: 146, y: 84 }, goal: { x: 246, y: 108 } },
      { left: { x: 204, y: 84 }, goal: { x: 104, y: 108 } },
      { left: { x: 146, y: 216 }, goal: { x: 246, y: 192 } },
      { left: { x: 84, y: 110 }, goal: { x: 108, y: 196 } },
      { left: { x: 266, y: 190 }, goal: { x: 242, y: 104 } },
    ]
    for (const { left, goal } of ways)
      for (const tenth of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
        const from = { x: left.x + tenth / 10, y: left.y + tenth / 10 }
        for (let step = 0; step <= 30; step++) {
          const point = { x: Math.floor(from.x + ((goal.x - from.x) * step) / 30), y: Math.floor(from.y + ((goal.y - from.y) * step) / 30) }
          assert.isTrue(SafeTriangle.holds({ point, from, card: box }), `${JSON.stringify(point)} from ${JSON.stringify(from)}`)
        }
      }
  })

  it('lets go of a mouse going along the items or away from the card', () => {
    assert.isFalse(SafeTriangle.holds({ point: { x: 100, y: 60 }, from, card }))
    assert.isFalse(SafeTriangle.holds({ point: { x: 120, y: 10 }, from, card }))
    assert.isFalse(SafeTriangle.holds({ point: { x: 90, y: 190 }, from, card }))
  })
})
