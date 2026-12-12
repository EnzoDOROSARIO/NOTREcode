import { assert, describe, it } from '@effect/vitest'
import { type WorkFile, WorkstreamMarkdown, WorkstreamProjection } from '@notrecode/workstream'
import type { Projection, RecapItem, RemoteState } from '@notrecode/workstream/contracts'

/**
 * B3 of plans/work/workstream-backends.md and owner decision 2 (2026-12-12): the repository → tracker projection as one
 * pure function, so the dry run and the real sync read the same plan. A workstream is the repository itself and gets no
 * object; a phase owns a milestone, a plan owns an issue whose body lists its items, a task is one of those lines.
 * Titles, checklists and statuses belong to the repository, so they are what a diff carries; an assignee belongs to the
 * tracker and can never appear in a patch.
 */

const file = (path: string, text: string): WorkFile => {
  const parsed = WorkstreamMarkdown.parse({ path, text })
  if (parsed === undefined) throw new Error(`${path} is not a work file`)
  return parsed
}

const workstream = file('plans/work/web.md', ['---', 'work: workstream', 'id: ws000001', '---', '# Web parity'].join('\n'))

const phase = (id = 'ph000001') => file(`plans/work/${id}.md`, ['---', 'work: phase', `id: ${id}`, 'workstream: ws000001', '---', `# Phase ${id}`].join('\n'))

const plan = (input: { readonly id: string; readonly title: string; readonly lines: ReadonlyArray<string> }) =>
  file(`plans/work/${input.id}.md`, ['---', 'work: plan', `id: ${input.id}`, 'workstream: ws000001', '---', `# ${input.title}`, '', ...input.lines].join('\n'))

const states = (changed: ReadonlyArray<Pick<RecapItem, 'id' | 'state'>> = []) =>
  new Map<RecapItem['id'], RecapItem['state']>(changed.map(item => [item.id, item.state]))

const projectionOf = (file: WorkFile): Projection => WorkstreamProjection.projectionOf(file, states())

const remoteOf = (input: { readonly id: string; readonly title: string; readonly checklistText: string }): RemoteState => ({
  remoteId: input.id,
  url: `https://github.com/astahmer/NOTREcode/issues/${input.id.replace(/^I_/u, '')}`,
  assignee: 'alice',
  priority: null,
  title: input.title,
  checklistText: input.checklistText,
})

/**
 * The state a sync leaves behind once it agreed with the tracker on every node the files hold: one remote object each and
 * the hash of its fields. Each test moves one side from here, so every difference it asserts is the one it made.
 */
const agreed = (files: ReadonlyArray<WorkFile>) => {
  const projections = WorkstreamProjection.projectionsAt(files, states())
  return {
    remote: projections.map(projection =>
      remoteOf({
        id: `I_${projection.nodeId}`,
        title: projection.title,
        checklistText: WorkstreamProjection.checklistTextOf(projection.checklist),
      }),
    ),
    synced: new Map(projections.map(projection => [projection.nodeId, WorkstreamProjection.syncedOf(projection, `I_${projection.nodeId}`)])),
  }
}

describe('WorkstreamProjection.projectionDiffOf', () => {
  it('creates one object per phase and plan, none for the workstream, with the status folded from the recap', () => {
    const files = [workstream, phase(), plan({ id: 'pn000001', title: 'Files', lines: ['- [x] A ^aaaa0001', '- [ ] B ^aaaa0002'] })]
    const diff = WorkstreamProjection.projectionDiffOf({
      to: files,
      changed: [{ id: 'aaaa0001', state: 'done' }],
      remote: [],
      synced: new Map(),
    })
    assert.deepStrictEqual(
      diff.create.map(each => [each.nodeId, each.fields.status]),
      [
        ['ph000001', 'open'],
        ['pn000001', 'partial'],
      ],
    )
    assert.deepStrictEqual(diff.update, [])
    assert.deepStrictEqual(diff.tombstone, [])
  })

  it('makes no call for a node that did not move since its last sync', () => {
    const files = [workstream, phase(), plan({ id: 'pn000001', title: 'Files', lines: ['- [x] A ^aaaa0001'] })]
    const diff = WorkstreamProjection.projectionDiffOf({ to: files, changed: [], ...agreed(files) })
    assert.deepStrictEqual(diff, { create: [], update: [], tombstone: [] })
  })

  it('updates the title alone when the file renames it, never a field the tracker owns', () => {
    const before = [workstream, phase(), plan({ id: 'pn000001', title: 'Files', lines: ['- [x] A ^aaaa0001'] })]
    const after = [workstream, phase(), plan({ id: 'pn000001', title: 'Files and trees', lines: ['- [x] A ^aaaa0001'] })]
    const diff = WorkstreamProjection.projectionDiffOf({ to: after, changed: [], ...agreed(before) })
    assert.deepStrictEqual(
      diff.update.map(each => [each.remoteId, Object.keys(each.fields)]),
      [['I_pn000001', ['title']]],
    )
    assert.isFalse(Object.hasOwn(diff.update[0]?.fields ?? {}, 'assignee'))
    assert.strictEqual(diff.update[0]?.fields.title, 'Files and trees')
    assert.strictEqual(diff.update[0]?.nodeId, 'pn000001')
  })

  it('tombstones a node the files no longer hold, and never deletes', () => {
    const before = [workstream, phase(), plan({ id: 'pn000001', title: 'Files', lines: ['- [ ] A ^aaaa0001'] })]
    const diff = WorkstreamProjection.projectionDiffOf({ to: [workstream, phase()], changed: [], ...agreed(before) })
    assert.deepStrictEqual(diff.tombstone, [{ nodeId: 'pn000001', remoteId: 'I_pn000001' }])
    assert.deepStrictEqual(diff.create, [])
    assert.deepStrictEqual(diff.update, [])
    assert.isFalse(Object.hasOwn(diff, 'delete'))
  })

  it('sends the status and checklist too when an item is ticked, and keeps the title out', () => {
    const before = [workstream, phase(), plan({ id: 'pn000001', title: 'Files', lines: ['- [ ] A ^aaaa0001'] })]
    const after = [workstream, phase(), plan({ id: 'pn000001', title: 'Files', lines: ['- [x] A ^aaaa0001'] })]
    const diff = WorkstreamProjection.projectionDiffOf({ to: after, changed: [{ id: 'aaaa0001', state: 'done' }], ...agreed(before) })
    assert.deepStrictEqual(Object.keys(diff.update[0]?.fields ?? {}).sort(), ['checklist', 'status'])
    assert.strictEqual(diff.update[0]?.fields.status, 'done')
  })

  it('leaves a field the tracker moved since the agreement to a proposal, never a blind overwrite', () => {
    const before = [workstream, phase(), plan({ id: 'pn000001', title: 'Files', lines: ['- [ ] A ^aaaa0001'] })]
    const after = [workstream, phase(), plan({ id: 'pn000001', title: 'Files and trees', lines: ['- [ ] A ^aaaa0001'] })]
    const state = agreed(before)
    const moved = state.remote.map(remote => (remote.remoteId === 'I_pn000001' ? { ...remote, title: 'Renamed on GitHub' } : remote))
    const diff = WorkstreamProjection.projectionDiffOf({ to: after, changed: [], remote: moved, synced: state.synced })
    assert.deepStrictEqual(diff, { create: [], update: [], tombstone: [] })
  })

  it('waits for a person when a linked issue is absent from a complete read, instead of creating a second one', () => {
    const files = [workstream, phase(), plan({ id: 'pn000001', title: 'Files', lines: ['- [ ] A ^aaaa0001'] })]
    const diff = WorkstreamProjection.projectionDiffOf({ to: files, changed: [], remote: [], synced: agreed(files).synced })
    assert.deepStrictEqual(diff, { create: [], update: [], tombstone: [] })
  })
})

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
