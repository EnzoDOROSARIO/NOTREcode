import { assert, describe, it } from '@effect/vitest'
import { Lookers } from '../src/ui/lookers.ts'

const ana = { person: 'a1b2c3d4e5f60718', participant: 'ana', name: 'Ana', session: 'ana-laptop', at: null, mine: false }
const ben = {
  person: '0f1e2d3c4b5a6978',
  participant: 'ben',
  name: null,
  session: 'ben-phone-1',
  at: { point: { x: 40, y: -12 }, selection: ['box-1', 'arrow-2'], view: { x: 0, y: 0, width: 800, height: 600 } },
  mine: false,
}

describe('the others on a board', () => {
  it('each view gets a cursor where it points, with what it selected; somebody without a name still gets one', () => {
    const drawn = Lookers.collaboratorsOf([ana, ben])
    assert.deepStrictEqual([...drawn.keys()], ['ana-laptop', 'ben-phone-1'])
    assert.isUndefined(drawn.get('ana-laptop')?.pointer)
    assert.strictEqual(drawn.get('ana-laptop')?.username, 'Ana')
    assert.deepStrictEqual(drawn.get('ben-phone-1')?.pointer, { x: 40, y: -12, tool: 'pointer' })
    assert.deepStrictEqual(drawn.get('ben-phone-1')?.selectedElementIds, { 'box-1': true, 'arrow-2': true })
    assert.strictEqual(drawn.get('ben-phone-1')?.username, Lookers.nameless)
  })

  it('a person keeps one colour on every view and every screen', () => {
    const laptop = Lookers.collaboratorsOf([ana]).get('ana-laptop')?.color
    const phone = Lookers.collaboratorsOf([{ ...ana, session: 'ana-phone-1' }]).get('ana-phone-1')?.color
    assert.deepStrictEqual(laptop, phone)
    assert.deepStrictEqual(laptop, Lookers.toneOf(ana.person))
  })
})

describe('where this person is', () => {
  const state = { scrollX: -100, scrollY: 50, zoom: { value: 2 }, width: 1280, height: 720, selectedElementIds: { 'box-1': true, gone: false } }

  it('is told in board coordinates: the part shown, the pointer and what is selected', () => {
    assert.deepStrictEqual(Lookers.placeOf(state, { x: 300, y: 20 }), {
      point: { x: 300, y: 20 },
      view: { x: 100, y: -50, width: 640, height: 360 },
      selection: ['box-1'],
    })
  })

  it('leaves out what the editor does not know yet, and keeps coordinates in bounds', () => {
    assert.deepStrictEqual(Lookers.placeOf({}, undefined), {})
    assert.deepStrictEqual(Lookers.placeOf({ width: 10, height: 10, scrollX: -5e12 }, { x: 9e12, y: 0 }), {
      point: { x: 1e9, y: 0 },
      view: { x: 1e9, y: 0, width: 10, height: 10 },
    })
  })
})

describe('following a view', () => {
  it('shows the part it sees, waits while it told none, and ends once it left or hid', () => {
    assert.deepStrictEqual(Lookers.followedView([ana, ben], 'ben-phone-1'), { _tag: 'View', view: ben.at.view })
    assert.deepStrictEqual(Lookers.followedView([ana, ben], 'ana-laptop'), { _tag: 'Wait' })
    assert.deepStrictEqual(Lookers.followedView([ana], 'ben-phone-1'), { _tag: 'Gone' })
  })

  it('following somebody onto the board follows their view that says where it is, else their newest, and nobody once they left', () => {
    const anaPhone = { ...ana, session: 'ana-phone-1', at: { view: { x: 10, y: 20, width: 390, height: 700 } } }
    assert.strictEqual(Lookers.viewOf([ana, anaPhone, ben], 'ana')?.session, 'ana-phone-1', 'the view that tells where it is')
    assert.strictEqual(Lookers.viewOf([ben, ana], 'ana')?.session, 'ana-laptop', 'with none telling, their newest')
    assert.isUndefined(Lookers.viewOf([ben], 'ana'), 'not on this board')
  })
})
