import { assert, describe, it } from '@effect/vitest'
import { statusSections } from '../src/commands/status.ts'

/** `notre status` prints a plugin's status item under the block its `StatusItem.section` names, never a hard-coded one. */
describe('status sections', () => {
  it('puts an item without a section under Activity and keeps each heading in declared order', () => {
    assert.deepStrictEqual(
      statusSections([
        { id: 'a.one', text: 'one', tone: null },
        { id: 'b.fleet', text: 'worker w1', tone: null, section: 'Elsewhere' },
        { id: 'c.budget', text: '3 € left', tone: 'warning', section: 'Budgets' },
        { id: 'a.two', text: 'two', tone: null },
      ]),
      [
        { title: 'Activity', lines: ['  one', '  two'] },
        { title: 'Elsewhere', lines: ['  worker w1'] },
        { title: 'Budgets', lines: ['  3 € left'] },
      ],
    )
  })

  it("prints an item's rows instead of its bar text, and no heading for an item with none", () => {
    assert.deepStrictEqual(
      statusSections([
        { id: 'runs.here', text: '2 at work', tone: null, lines: ['thread a running', 'thread b queued'] },
        { id: 'runs.elsewhere', text: '0 elsewhere', tone: null, section: 'Elsewhere', lines: [] },
      ]),
      [{ title: 'Activity', lines: ['  thread a running', '  thread b queued'] }],
    )
  })

  it('has no section when no item has a text', () => {
    assert.deepStrictEqual(statusSections([]), [])
  })
})
