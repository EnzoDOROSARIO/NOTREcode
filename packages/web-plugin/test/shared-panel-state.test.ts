import { assert, describe, it } from '@effect/vitest'
import { SharedPanelRefused } from '@notrecode/runtime-contracts/shared-panel-feed'
import { Schema } from 'effect'
import {
  answered,
  type Call,
  changedTogether,
  emptyPanel,
  type Merge,
  noticeOf,
  type PanelState,
  received,
  refused,
  take,
  wireChanges,
} from '../src/shared-panel-state.ts'

const late = new SharedPanelRefused({
  reason: 'late',
  message: 'A later call of the same client was stored before this one, so nothing of this call was saved.',
  hint: 'Reload the page.',
})
const change = (value: number) => ({ value, base: 0, held: false })
const changes: ReadonlyArray<[string, ReturnType<typeof change>]> = [
  ['a', change(1)],
  ['b', change(2)],
]

describe('a call refused as late', () => {
  it('keeps every change of the call here with its word, and sends none again', () => {
    const sending: Call = { count: 2, changes: new Map(changes), single: false, lost: false, together: false, fulls: 0 }
    const state: PanelState = { ...emptyPanel, sending }
    const next = refused(state, sending, late)
    assert.isUndefined(next.sending)
    assert.lengthOf(next.singles, 0)
    assert.deepStrictEqual(
      next.local,
      new Map([
        ['a', { ...change(1), refused: late.message }],
        ['b', { ...change(2), refused: late.message }],
      ]),
    )
  })

  it('leaves out a key that has a newer change waiting', () => {
    const sending: Call = { count: 2, changes: new Map(changes), single: false, lost: false, together: false, fulls: 0 }
    const waiting = new Map([['b', { value: 3, base: 0, held: true }]])
    const state: PanelState = { ...emptyPanel, sending, waiting }
    const next = refused(state, sending, late)
    assert.isUndefined(next.sending)
    assert.lengthOf(next.singles, 0)
    assert.deepStrictEqual([...next.local], [['a', { ...change(1), refused: late.message }]])
    assert.deepStrictEqual(next.waiting, waiting)
  })
})

describe('a panel whose id stands for another one now', () => {
  it('drops a message that was still being sent again and tells the person why its changes stayed here', () => {
    const sending: Call = { count: 2, changes: new Map([['a', change(1)]]), single: false, lost: false, together: false, fulls: 0 }
    const state: PanelState = { ...emptyPanel, panel: 'one', sending, failed: { message: 'x' } }
    const next = received(state, { _tag: 'Values', panel: 'two', closed: null, all: false, entries: [], you: null, upTo: 0 })
    assert.isUndefined(next.failed)
    assert.deepStrictEqual(noticeOf(next), {
      kind: 'failed',
      text: 'This change is not saved: it was made for what was open here before. Make it again to save it here.',
    })
  })
})

describe('keys changed from their revision', () => {
  type Shape = { readonly x: number; readonly color: string }
  const shape = (x: number, color = 'black'): Shape => ({ x, color })
  const shapeOf = Schema.decodeUnknownSync(Schema.Struct({ x: Schema.Number, color: Schema.String }))
  const entry = (key: string, value: Shape, revision: number) => ({ key, value, revision })
  const board: PanelState = {
    ...emptyPanel,
    startsFrom: 'shape:',
    panel: 'board',
    server: new Map([
      ['shape:a', entry('shape:a', shape(0), 1)],
      ['shape:b', entry('shape:b', shape(0), 2)],
    ]),
  }
  // Only what this person changed goes on top: place or colour, never both at once.
  const merge: Merge = ({ mine, was, kept }) => {
    const [own, before, other] = [shapeOf(mine), shapeOf(was), shapeOf(kept)]
    const movedHere = own.x !== before.x
    const coloredHere = own.color !== before.color
    if ((movedHere && other.x !== before.x) || (coloredHere && other.color !== before.color)) return undefined
    return { x: movedHere ? own.x : other.x, color: coloredHere ? own.color : other.color }
  }
  const send = (state: PanelState) => {
    const [call, next] = take({ ...state, mayWrite: true, fresh: true })
    assert.isDefined(call)
    return [call!, next] as const
  }

  it('names the revision each change was made on, and a group goes as one call', () => {
    const made = changedTogether(
      board,
      [
        ['shape:a', { value: shape(5), held: false }],
        ['view:grid', { value: true, held: true }],
      ],
      true,
      true,
    )
    const [call] = send(made)
    assert.isTrue(call.together)
    assert.deepStrictEqual(wireChanges(call, 'shape:'), [
      { key: 'shape:a', value: shape(5), from: 1 },
      { key: 'view:grid', value: true, held: 0 },
    ])
  })

  it('a change nobody pressed for goes out as such, so the server records it as the page’s', () => {
    const made = changedTogether(board, [['view:grid', { value: true, held: true }]], false, false)
    const [call] = send(made)
    assert.deepStrictEqual(wireChanges(call, 'shape:'), [{ key: 'view:grid', value: true, held: 0, pressed: false }])
  })

  it('a change that gave way goes on top of the kept value, from its revision; one held back by its group goes again as it is', () => {
    const made = changedTogether(
      board,
      [
        ['shape:a', { value: shape(5), held: false }],
        ['shape:b', { value: shape(7), held: false }],
      ],
      true,
      true,
    )
    const [call, sending] = send(made)
    const next = answered(
      sending,
      call,
      {
        panel: 'board',
        changes: [
          { saved: false, entry: entry('shape:a', shape(0, 'red'), 3) },
          { saved: false, entry: entry('shape:b', shape(0), 2) },
        ],
      },
      merge,
    )
    assert.isFalse(next.gaveWay)
    assert.deepStrictEqual(
      [...next.waiting].map(([key, change]) => [key, change.value, change.base, change.tries]),
      [
        ['shape:a', shape(5, 'red'), 3, 1],
        ['shape:b', shape(7), 2, 1],
      ],
    )
    const [again] = send(next)
    assert.isTrue(again.together)
    assert.deepStrictEqual(
      wireChanges(again, 'shape:').map(change => ('from' in change ? change.from : undefined)),
      [3, 2],
    )
  })

  it('when both changed the same part the kept value stays for the whole group, and the person is told', () => {
    const made = changedTogether(
      board,
      [
        ['shape:a', { value: shape(5), held: false }],
        ['shape:b', { value: shape(7), held: false }],
      ],
      true,
      true,
    )
    const [call, sending] = send(made)
    const next = answered(
      sending,
      call,
      {
        panel: 'board',
        changes: [
          { saved: false, entry: entry('shape:a', shape(9), 3) },
          { saved: false, entry: entry('shape:b', shape(0), 2) },
        ],
      },
      merge,
    )
    assert.lengthOf(next.waiting, 0)
    assert.isTrue(next.gaveWay)
    assert.deepStrictEqual(noticeOf(next)?.kind, 'gave-way')
  })

  it('stops after three merges', () => {
    let state = changedTogether(board, [['shape:a', { value: shape(5), held: false }]], true, false)
    for (let round = 0; round < 4; round += 1) {
      const [call, sending] = send(state)
      state = answered(sending, call, { panel: 'board', changes: [{ saved: false, entry: entry('shape:a', shape(0, `c${round}`), 10 + round) }] }, merge)
    }
    assert.lengthOf(state.waiting, 0)
    assert.isTrue(state.gaveWay)
  })

  it('a refused group is never taken apart into single changes', () => {
    const made = changedTogether(
      board,
      [
        ['shape:a', { value: shape(5), held: false }],
        ['shape:b', { value: shape(7), held: false }],
      ],
      true,
      true,
    )
    const [call, sending] = send(made)
    const bad = new SharedPanelRefused({ reason: 'bad-value', message: 'The board does not take this shape.', hint: 'Draw it again.' })
    const next = refused(sending, call, bad)
    assert.lengthOf(next.singles, 0)
    assert.deepStrictEqual(noticeOf(next), { kind: 'failed', text: 'This change is not saved: The board does not take this shape.' })
  })

  it('a call is cut between groups, not inside one', () => {
    let state = board
    for (let index = 0; index < 499; index += 1) state = changedTogether(state, [[`shape:n${index}`, { value: shape(index), held: false }]], true, false)
    state = changedTogether(
      state,
      [
        ['shape:p', { value: shape(1), held: false }],
        ['shape:q', { value: shape(2), held: false }],
      ],
      true,
      true,
    )
    const [first, rest] = send(state)
    assert.strictEqual(first.changes.size, 499)
    assert.isFalse(first.together)
    assert.deepStrictEqual([...rest.waiting.keys()], ['shape:p', 'shape:q'])
  })
})
