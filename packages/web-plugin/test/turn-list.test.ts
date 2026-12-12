import { assert, describe, it } from '@effect/vitest'
import { type TurnRef, turnList, turnName } from '../src/turn-list.ts'

/**
 * The turns a thread panel publishes for its own islands (`apps/web` `thread-panel-part.ts`, read by the composer
 * statistics' jump list): the rail's own list, keyed by thread, so a jump never counts the messages again.
 */

const turn = (over: Partial<TurnRef> = {}): TurnRef => ({
  elementId: 'msg-1',
  title: 'Fix the login',
  preview: 'Fixing it now',
  kind: 'Answered',
  ...over,
})

describe('turnList', () => {
  it('keeps one list per thread, so two thread tabs never read each other’s turns', () => {
    turnList.publish({ thread: 'a', turns: [turn({ elementId: 'msg-a' })] })
    turnList.publish({ thread: 'b', turns: [turn({ elementId: 'msg-b' }), turn({ elementId: 'msg-c' })] })
    assert.deepStrictEqual(
      turnList.of('a').map(each => each.elementId),
      ['msg-a'],
    )
    assert.deepStrictEqual(
      turnList.of('b').map(each => each.elementId),
      ['msg-b', 'msg-c'],
    )
    // A thread no panel drew yet has none: the jump list draws nothing until the rail does.
    assert.deepStrictEqual(turnList.of('never-shown'), [])
  })

  it('takes the panel’s next draw in place of the last', () => {
    turnList.publish({ thread: 'c', turns: [turn({ elementId: 'msg-1' })] })
    turnList.publish({ thread: 'c', turns: [turn({ elementId: 'msg-2', title: 'And then' })] })
    assert.deepStrictEqual(
      turnList.of('c').map(each => each.title),
      ['And then'],
    )
  })
})

describe('turnName', () => {
  it('names a turn by the person’s words', () => {
    assert.strictEqual(turnName(turn()), 'Fix the login')
  })

  it('names a message that carried no words by what answered it, and keeps the rail’s name until an answer comes', () => {
    assert.strictEqual(turnName(turn({ title: 'User message', preview: 'Here is the plan' })), 'Here is the plan')
    assert.strictEqual(turnName(turn({ title: 'User message', preview: '' })), 'User message')
  })
})
