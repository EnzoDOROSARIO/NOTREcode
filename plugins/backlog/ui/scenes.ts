import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'
import type { Board, Column, Item } from '../src/contracts.ts'

/**
 * The Backlog island's scenes (`plugins/backlog/src/ui/board.ts`, plans/sandbox.md chunk A): a board with no
 * item, the read still in flight, a read that failed, and the five states an item can be in — claimed and in progress, a
 * run that failed, one held in review, one mirrored from a tracker, and one closed. A scene answers `backlog.list` with
 * the board it sends, so the `.effect` test, the browser showcase and the screenshot runner all render the same columns
 * and cards through the real component.
 *
 * A moment in a capture never moves: the fixtures were written against one fixed clock. `backlog-loading` declares no
 * fixture on purpose — its read never settles, which is what the loading scene shows. `backlog-phone` draws the populated
 * board at 390 px, where the columns scroll sideways instead of shrinking.
 *
 * The error scene renders the board's off state: the island reads any failure of `backlog.list` — a failed read included,
 * since this scene's refusal names the operation — as "the plugin is off", which is what the switch it offers turns on.
 */

const now = 1_766_000_000_000
const hour = 3_600_000

const column = (id: string, name: string, category: Column['category']): Column => ({ id, name, category })

const columns: ReadonlyArray<Column> = [
  column('backlog', 'Backlog', 'backlog'),
  column('todo', 'Todo', 'todo'),
  column('doing', 'In progress', 'doing'),
  column('review', 'Review', 'review'),
  column('done', 'Done', 'done'),
]

const person = { id: 'local', kind: 'human' }
const agent = { id: 'explorer', kind: 'agent' }

const item = (input: {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly priority: Item['priority']
  readonly body?: string
  readonly tags?: ReadonlyArray<string>
  readonly attention?: Item['attention']
  readonly attentionNote?: string
  readonly claim?: Item['claim']
  readonly external?: Item['external']
  readonly links?: Item['links']
  readonly revision?: number
  readonly estimate?: number
  readonly dueOn?: string
  readonly parent?: string
}): Item => ({
  id: input.id,
  title: input.title,
  body: input.body ?? '',
  status: input.status,
  priority: input.priority,
  tags: [...(input.tags ?? [])],
  assignee: input.claim === undefined || input.claim === null ? null : input.claim.holder,
  parent: input.parent ?? null,
  attention: input.attention ?? 'none',
  attentionNote: input.attentionNote ?? null,
  links: [...(input.links ?? [])],
  claim: input.claim ?? null,
  external: input.external ?? null,
  budgetMicros: null,
  estimate: input.estimate ?? null,
  dueOn: input.dueOn ?? null,
  rank: 0,
  revision: input.revision ?? 1,
  createdBy: person,
  createdAt: now - 6 * hour,
  updatedAt: now - hour,
})

const claimed = item({
  id: 'k3f9',
  title: 'Open a scene by its URL in the viewer',
  status: 'doing',
  priority: 'high',
  body: 'A deep link names one scene, so a capture, a docs page and a person load the same page.',
  tags: ['sandbox'],
  claim: { holder: agent, at: now - 2 * hour, until: now + hour },
  links: [{ type: 'thread' as const, target: 't1', relation: 'attempt' as const, at: now - 2 * hour }],
  revision: 3,
  estimate: 5,
  dueOn: '2025-12-20',
})

/** Two sub-items of the claimed one: the card reads 1/2 sub. */
const firstChild = item({ id: 'c1h8', title: 'Parse the scene id from the query', status: 'done', priority: 'high', parent: 'k3f9', estimate: 2 })
const secondChild = item({
  id: 'c2h9',
  title: 'Scroll the picked scene into view',
  status: 'todo',
  priority: 'medium',
  parent: 'k3f9',
  estimate: 3,
  tags: ['sandbox'],
})

const blocked = item({
  id: 'm7p2',
  title: 'Price the fixture before the capture runs',
  status: 'todo',
  priority: 'urgent',
  tags: ['capture'],
  estimate: 1,
  attention: 'blocked',
  attentionNote: 'the run failed: the fixture does not match its output',
  links: [{ type: 'run' as const, target: 'run-scene-1', relation: 'attempt' as const, at: now - hour }],
})

const inReview = item({ id: 'r5c8', title: 'Group the viewer list by plugin', status: 'review', priority: 'medium', attention: 'review' })

const mirrored = item({
  id: 'z2q6',
  title: 'Mirror the tracker issue that closed',
  status: 'backlog',
  priority: 'low',
  tags: ['sync'],
  attention: 'tracker',
  attentionNote: 'linear closed MAO-142',
  external: { source: 'linear', key: 'MAO-142', url: 'https://linear.app/maocode/issue/MAO-142', state: 'closed', version: '7', syncedAt: now - hour },
})

const shipped = item({ id: 'd4v7', title: 'Ship the phone layout', status: 'done', priority: 'none', revision: 2 })

const board = (items: ReadonlyArray<Item>) => ({ ok: true as const, output: { columns, items } satisfies Board })

export default defineScenes({
  plugin: 'backlog',
  scenes: [
    {
      id: 'backlog-empty',
      label: 'A board with no item on it',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [{ operation: 'backlog.list', reply: board([]) }],
    },
    { id: 'backlog-loading', label: 'Reading the board', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'backlog-error',
      label: 'The read failed, so the board draws its off state',
      state: 'error',
      viewport: 'desktop',
      fixtures: [{ operation: 'backlog.list', reply: { ok: false, error: 'BacklogStoreError: database is locked — check the SQLite file' } }],
    },
    {
      id: 'backlog-populated',
      label: 'One item per state: claimed, blocked, in review, mirrored and done',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [{ operation: 'backlog.list', reply: board([claimed, blocked, inReview, mirrored, shipped, firstChild, secondChild]) }],
    },
    {
      id: 'backlog-phone',
      label: 'The board on a phone',
      state: 'phone',
      viewport: 'phone',
      fixtures: [{ operation: 'backlog.list', reply: board([claimed, blocked, inReview, mirrored, shipped, firstChild, secondChild]) }],
    },
  ],
})
