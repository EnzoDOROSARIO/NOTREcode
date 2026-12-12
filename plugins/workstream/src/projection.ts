import { ContentHash } from '@notrecode/kernel/hash'
import { Schema } from 'effect'
import { type Projection, ProjectionItem, type RecapItem, type RemoteState, ProjectionStatus } from './contracts.ts'
import { WorkId, type WorkFile } from './markdown.ts'

/**
 * The repository → tracker projection (plans/work/workstream-backends.md B3, WH28) as one pure function: a dry run and a
 * real sync read the same plan from the same inputs, and a test never needs a tracker. Owner decision 2 (2026-12-12)
 * fixes the hierarchy here: a workstream is the repository itself and has no object, a phase owns a milestone, a plan owns
 * an issue whose body lists its items, and a task is one of those lines. Titles, checklists and statuses belong to the
 * repository; an assignee, a priority and a comment belong to the tracker and never appear in a patch.
 */

const ProjectedField = Schema.Literals(['title', 'checklist', 'status'])
type ProjectedField = typeof ProjectedField.Type

const repoOwned: ReadonlyArray<ProjectedField> = ['title', 'checklist', 'status']

/** What the repository says a node is: the three fields it owns, in the shape a tracker object holds them. */
const ProjectionFields = Schema.Struct({
  title: Schema.String,
  checklist: Schema.Array(ProjectionItem),
  status: ProjectionStatus,
})
type ProjectionFields = typeof ProjectionFields.Type

/** The part of those fields one update carries, so a field that did not move keeps the value the tracker holds. */
const ProjectionPatch = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  checklist: Schema.optionalKey(Schema.Array(ProjectionItem)),
  status: Schema.optionalKey(ProjectionStatus),
})
type ProjectionPatch = typeof ProjectionPatch.Type

/**
 * What one pass would do: create the object of a node the tracker does not hold, update the fields of one it does,
 * tombstone the object of a node the work files no longer hold (never a delete: the tracker keeps its history).
 */
const ProjectionDiff = Schema.Struct({
  create: Schema.Array(Schema.Struct({ nodeId: WorkId, fields: ProjectionFields })),
  update: Schema.Array(Schema.Struct({ nodeId: WorkId, remoteId: Schema.String, fields: ProjectionPatch })),
  tombstone: Schema.Array(Schema.Struct({ nodeId: WorkId, remoteId: Schema.String })),
})
type ProjectionDiff = typeof ProjectionDiff.Type

/** What a sync recorded for one linked node: the tracker's id and the hash of every repository-owned field. */
const SyncedNode = Schema.Struct({ remoteId: Schema.String, hashes: Schema.Record(Schema.String, Schema.String) })
type SyncedNode = typeof SyncedNode.Type

/**
 * A short, stable hash of one field's agreed value: the same text hashes the same in every process, and comparing what
 * both sides hold needs no cryptographic digest. The kernel's `ContentHash` is the workspace's one home of the
 * algorithm, so this module imports it instead of writing the mixing loop again (packages/kernel/test/hash.test.ts).
 */
const hashOf = (text: string): string => ContentHash.short(text)

/**
 * The checklist as the task list a tracker's issue body carries: its items in file order, one line each, ids kept so a
 * line can be followed back to the work file.
 */
const checklistTextOf = (checklist: ReadonlyArray<ProjectionItem>): string =>
  checklist.map(item => `- [${item.checked ? 'x' : ' '}] ${item.text} ^${item.id}`).join('\n')

const valueOf = (fields: ProjectionFields, field: ProjectedField): string =>
  field === 'title' ? fields.title : field === 'checklist' ? checklistTextOf(fields.checklist) : fields.status

/** The hash of every repository-owned field of one node, as a sync records it once both sides agreed. */
const hashesOf = (fields: ProjectionFields): Record<string, string> => Object.fromEntries(repoOwned.map(field => [field, hashOf(valueOf(fields, field))]))

/** What the tracker itself reads for a field, or undefined when its read carries no such field (a status, today). */
const remoteValueOf = (remote: RemoteState, field: ProjectedField): string | undefined =>
  field === 'title' ? remote.title : field === 'checklist' ? remote.checklistText : undefined

const statusOf = (checked: ReadonlyArray<boolean>, reverted: boolean): typeof Projection.Type.status => {
  if (reverted) return 'reverted'
  const done = checked.filter(Boolean).length
  if (done === 0) return 'open'
  return done === checked.length ? 'done' : 'partial'
}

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

/** What a sync stores once it agreed with the tracker: the node's id and the hash of each field both sides hold. */
const syncedOf = (projection: Projection, remoteId: string): SyncedNode => ({
  remoteId,
  hashes: hashesOf({ title: projection.title, checklist: projection.checklist, status: projection.status }),
})

/**
 * What one pass writes: a create for every phase and plan the tracker does not hold yet, an update of the fields that
 * moved since the last agreement and that the tracker did not move first (a field it edited waits for a proposal, B6),
 * and a tombstone for a node the work files no longer hold. A linked node a complete read does not hold at all is left to
 * a person, never replaced by a second object.
 */
const projectionDiffOf = (input: {
  readonly to: ReadonlyArray<WorkFile>
  readonly changed: ReadonlyArray<Pick<RecapItem, 'id' | 'state'>>
  readonly remote: ReadonlyArray<RemoteState>
  readonly synced: ReadonlyMap<WorkId, SyncedNode>
}): ProjectionDiff => {
  const states = new Map<WorkId, RecapItem['state']>(input.changed.map(item => [item.id, item.state]))
  const projections = projectionsAt(input.to, states)
  const remoteById = new Map(input.remote.map(remote => [remote.remoteId, remote]))
  const held = new Set(projections.map(projection => projection.nodeId))
  const create: Array<ProjectionDiff['create'][number]> = []
  const update: Array<ProjectionDiff['update'][number]> = []
  const tombstone: Array<ProjectionDiff['tombstone'][number]> = []
  for (const projection of projections) {
    const fields: ProjectionFields = { title: projection.title, checklist: projection.checklist, status: projection.status }
    const agreed = input.synced.get(projection.nodeId)
    if (agreed === undefined) {
      create.push({ nodeId: projection.nodeId, fields })
      continue
    }
    const remote = remoteById.get(agreed.remoteId)
    if (remote === undefined) continue
    const hashes = hashesOf(fields)
    const patch: { -readonly [Field in keyof ProjectionPatch]: ProjectionPatch[Field] } = {}
    for (const field of repoOwned) {
      if (hashes[field] === agreed.hashes[field]) continue
      const there = remoteValueOf(remote, field)
      if (there !== undefined && hashOf(there) !== agreed.hashes[field]) continue
      if (field === 'title') patch.title = fields.title
      if (field === 'checklist') patch.checklist = fields.checklist
      if (field === 'status') patch.status = fields.status
    }
    if (patch.title !== undefined || patch.checklist !== undefined || patch.status !== undefined)
      update.push({ nodeId: projection.nodeId, remoteId: agreed.remoteId, fields: patch })
  }
  for (const [nodeId, agreed] of [...input.synced].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))
    if (!held.has(nodeId)) tombstone.push({ nodeId, remoteId: agreed.remoteId })
  return { create, update, tombstone }
}

export const WorkstreamProjection = { projectionOf, projectionsAt, projectionDiffOf, checklistTextOf, hashesOf, syncedOf }
