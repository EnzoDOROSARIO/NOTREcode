import { assert, describe, it } from '@effect/vitest'
import { type WorkFile, WorkstreamMarkdown, WorkstreamProjection } from '@notrecode/workstream'
import type { Projection, RecapItem } from '@notrecode/workstream/contracts'

/**
 * B3 of plans/work/workstream-backends.md and owner decision 2 (2026-12-12): the repository → tracker projection as one
 * pure function, so the dry run and the real sync read the same plan. A workstream is the repository itself and gets no
 * object; a phase owns a milestone, a plan owns an issue whose body lists its items, a task is one of those lines.
 * Titles, checklists and statuses belong to the repository; an assignee belongs to the tracker. The pass that compares
 * the two sides is the sync engine's, so this file only proves the projection itself.
 */

const file = (path: string, text: string): WorkFile => {
  const parsed = WorkstreamMarkdown.parse({ path, text })
  if (parsed === undefined) throw new Error(`${path} is not a work file`)
  return parsed
}

const plan = (input: { readonly id: string; readonly title: string; readonly lines: ReadonlyArray<string> }) =>
  file(`plans/work/${input.id}.md`, ['---', 'work: plan', `id: ${input.id}`, 'workstream: ws000001', '---', `# ${input.title}`, '', ...input.lines].join('\n'))

const states = (changed: ReadonlyArray<Pick<RecapItem, 'id' | 'state'>> = []) =>
  new Map<RecapItem['id'], RecapItem['state']>(changed.map(item => [item.id, item.state]))

const projectionOf = (file: WorkFile): Projection => WorkstreamProjection.projectionOf(file, states())

describe('WorkstreamProjection.projectionOf', () => {
  it('reads a plan as one issue body checklist, keeping each item id on its line', () => {
    const node = projectionOf(plan({ id: 'pn000001', title: 'Files', lines: ['- [x] A ^aaaa0001', '- [ ] B ^aaaa0002'] }))
    assert.strictEqual(WorkstreamProjection.checklistTextOf(node.checklist), '- [x] A ^aaaa0001\n- [ ] B ^aaaa0002')
    assert.deepStrictEqual(
      node.checklist.map(item => item.checked),
      [true, false],
    )
    assert.strictEqual(node.status, 'partial')
  })
})
