import { type Projection, ProjectionItem, type RecapItem } from './contracts.ts'
import { WorkId, type WorkFile } from './markdown.ts'

/**
 * The repository → tracker projection (plans/work/workstream-backends.md B3, WH28) as one pure function: a dry run and a
 * real sync read the same plan from the same inputs, and a test never needs a tracker. Owner decision 2 (2026-12-12)
 * fixes the hierarchy here: a workstream is the repository itself and has no object, a phase owns a milestone, a plan owns
 * an issue whose body lists its items, and a task is one of those lines. Titles, checklists and statuses belong to the
 * repository; an assignee, a priority and a comment belong to the tracker and never appear in a patch.
 */

/**
 * The checklist as the task list a tracker's issue body carries: its items in file order, one line each, ids kept so a
 * line can be followed back to the work file.
 */
const checklistTextOf = (checklist: ReadonlyArray<ProjectionItem>): string =>
  checklist.map(item => `- [${item.checked ? 'x' : ' '}] ${item.text} ^${item.id}`).join('\n')

const statusOf = (checked: ReadonlyArray<boolean>, reverted: boolean): typeof Projection.Type.status => {
  if (reverted) return 'reverted'
  const done = checked.filter(Boolean).length
  if (done === 0) return 'open'
  return done === checked.length ? 'done' : 'partial'
}

/** The object a tracker holds for a node: a phase is a milestone, a plan an issue (owner decision 2). */
const kindOf = (file: WorkFile): 'milestone' | 'issue' => (file.kind === 'phase' ? 'milestone' : 'issue')

/**
 * One work file as the tracker holds the node it owns: `states` is the recap's fold at the tip, so a landed trailer
 * decides a ticked box just as the file does. A workstream file makes no object, because the repository is the
 * workstream.
 */
const projectionOf = (file: WorkFile, states: ReadonlyMap<WorkId, RecapItem['state']> = new Map()): Projection => {
  const items = file.items.flatMap(item => (item.id === null ? [] : [{ item, id: item.id, state: states.get(item.id) }]))
  const checklist = items.map(({ item, id, state }) => ({ id, text: item.text, checked: state === undefined ? item.checked : state === 'done' }))
  return {
    nodeId: file.id,
    kind: kindOf(file),
    title: file.title,
    checklist,
    status: statusOf(
      checklist.map(item => item.checked),
      items.some(({ state }) => state === 'reverted'),
    ),
  }
}

/** Every node a tracker holds, by path, so two runs project the same nodes in the same order. */
const projectionsAt = (files: ReadonlyArray<WorkFile>, states: ReadonlyMap<WorkId, RecapItem['state']>): ReadonlyArray<Projection> =>
  files
    .filter(file => file.kind === 'phase' || file.kind === 'plan')
    .toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
    .map(file => projectionOf(file, states))

export const WorkstreamProjection = { projectionOf, projectionsAt, checklistTextOf }
