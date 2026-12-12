import { assert, describe, it } from '@effect/vitest'
import planScreen from '../src/tui/plan.ts'

/** The empty plan `todos.get` answers for any thread without one: no steps, nothing written yet. */
const empty = (threadId: string) => ({
  threadId,
  writes: 0,
  label: 'No plan',
  total: 0,
  completed: 0,
  done: false,
  steps: [],
})

/** Enter on a row: the message it refuses with, which is the help a person reads on the screen. */
const refusal = (threadId: string): string => {
  const row = planScreen.rows(empty(threadId))[0]!
  return (() => {
    try {
      planScreen.actions[0]!.input(row)
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
    return ''
  })()
}

describe('the plan screen names the in-app way to a plan', () => {
  it('no thread open: the row and Enter name the in-app thread list, not a CLI listing', () => {
    const row = planScreen.rows(empty('no-thread'))[0]!
    assert.include(row.detail, 'shift+tab')
    assert.notInclude(row.detail, 'notre threads list')
    assert.throws(() => planScreen.actions[0]!.input(row), /shift\+tab to the thread list/)
  })

  it('a thread with no plan: Enter says the agent writes it', () => {
    const message = refusal('t1')
    assert.match(message, /the agent writes this thread's plan with todos_write/)
    assert.notInclude(message, 'notre threads list')
  })
})
