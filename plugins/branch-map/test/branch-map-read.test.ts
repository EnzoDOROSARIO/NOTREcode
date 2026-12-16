import { questionsList } from '@notrecode/agent-loop/questions'
import { integrationsList } from '@notrecode/integration-queue/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { CallerGrant } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { runsList } from '@notrecode/runs/contracts'
import { vcsLog } from '@notrecode/workspace/contracts'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { branchMapRead } from '../src/contracts.ts'
import { branchMapPlugin } from '../src/index.ts'

/**
 * `branchMap.read` joins four owners' reads. These fixtures stand in for the workspace, runs, agent-loop and
 * integration-queue plugins: each contributes the `impl` of its own operation, so the join, the window and what a
 * missing owner leaves unknown are tested through the kernel without a repository.
 */

const hour = 3_600_000
const now = 400 * hour

type LogOutput = typeof vcsLog.output.Type
type Revision = LogOutput['revisions'][number]

const graph = { lane: 0, color: 0, laneCount: 1, incoming: [], passing: [], outgoing: [] }
const revision = (commitId: string, parent: string, hours: number, fields: Partial<Revision> = {}): Revision => ({
  changeId: `change-${commitId}`,
  shortId: commitId.slice(0, 4),
  uniquePrefix: commitId.slice(0, 2),
  commitId,
  description: `feat: ${commitId}`,
  empty: false,
  author: 'agent',
  timestamp: hours * hour,
  parents: [parent],
  bookmarks: [],
  tags: [],
  workspaces: [],
  workingCopy: false,
  conflict: false,
  immutable: false,
  graph,
  ...fields,
})
const workspace = (thread: string, label: string) => [{ name: `thread-${thread}`, label, thread }]

const log = (vcs: 'jj' | 'git'): LogOutput => ({
  root: '/repo',
  vcs,
  revset: 'work',
  truncated: false,
  landmarks: [{ id: 'trunk', label: 'main', changeId: 'change-aa01' }],
  checkout: { kind: 'root', name: 'default', repository: '/repo' },
  revisions: [
    revision('aa01', 'root', 300, { immutable: true, bookmarks: [{ name: 'main', remote: null }] }),
    revision('ab01', 'aa01', 390, { workspaces: workspace('t-ask', 'Palette row plate') }),
    revision('ac01', 'ab01', 395, { workspaces: workspace('t-work', 'Stacked work') }),
    revision('ad01', 'aa01', 396, { workspaces: workspace('t-land', 'Land me') }),
    revision('ae01', 'aa01', 10, { bookmarks: [{ name: 'keep/old', remote: null }] }),
  ],
})

const run = (threadId: string) => ({
  runId: `run-${threadId}`,
  kind: 'agent-turn',
  threadId,
  state: 'running' as const,
  reason: null,
  pendingApproval: null,
  pendingWait: null,
  createdAt: now,
  updatedAt: now,
})

const question = (threadId: string, text: string) => ({
  id: `q-${threadId}`,
  askedBy: 'agent',
  recipient: 'person',
  threadId,
  question: text,
  options: [],
  multiSelect: false,
  allowCustom: true,
  preview: null,
  status: 'open' as const,
  answer: null,
  links: [],
  createdAt: now,
  expiresAt: now + hour,
})

const queued = (thread: string) => ({
  id: `i-${thread}`,
  thread,
  project: '/repo',
  base: 'main',
  target: '/repo#main',
  status: 'queued' as const,
  attempts: 0,
  runId: null,
  description: null,
  requestedBy: { kind: 'human' as const, id: 'person', installation: null },
  enqueuedAt: now,
  startedAt: null,
  settledAt: null,
  checkRunId: null,
  conflicts: [],
  failedChecks: [],
  note: null,
})

/** The owners of the four reads; `owners` names the ones present, as plugins a person turned on. */
const ownersPlugin = (options: { readonly vcs: 'jj' | 'git'; readonly owners: ReadonlyArray<'runs' | 'questions' | 'integrations'> }) =>
  definePlugin({
    id: 'branch-map-owners',
    version: '1.0.0',
    operations: [
      vcsLog,
      ...(options.owners.includes('runs') ? [runsList] : []),
      ...(options.owners.includes('questions') ? [questionsList] : []),
      ...(options.owners.includes('integrations') ? [integrationsList] : []),
    ],
    setup: Effect.sync(() => [
      whenLoaded(contribute(vcsLog).impl({ name: 'fixture', run: () => Effect.succeed(log(options.vcs)) })),
      ...(options.owners.includes('runs') ? [whenLoaded(contribute(runsList).impl({ name: 'fixture', run: () => Effect.succeed([run('t-work')]) }))] : []),
      ...(options.owners.includes('questions')
        ? [whenLoaded(contribute(questionsList).impl({ name: 'fixture', run: () => Effect.succeed([question('t-ask', 'Keep the old row height?')]) }))]
        : []),
      ...(options.owners.includes('integrations')
        ? [whenLoaded(contribute(integrationsList).impl({ name: 'fixture', run: () => Effect.succeed([queued('t-land')]) }))]
        : []),
    ]),
  })

const readWith = (options: Parameters<typeof ownersPlugin>[0], input: typeof branchMapRead.input.Type = {}) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(now)
    const kernel = yield* makeKernel([ownersPlugin(options), branchMapPlugin()])
    return yield* kernel.invoke(branchMapRead, input)
  })

describe('branchMap.read', () => {
  it.effect('joins the graph with who works, who waits and what lands, and keeps the window', () =>
    Effect.gen(function* () {
      const map = yield* readWith({ vcs: 'jj', owners: ['runs', 'questions', 'integrations'] })
      const byName = new Map(map.branches.map(branch => [branch.name, branch]))
      assert.strictEqual(map.trunk, 'main')
      assert.deepStrictEqual(map.branches.map(branch => branch.name).toSorted(), ['Land me', 'Palette row plate', 'Stacked work'])
      assert.strictEqual(byName.get('Palette row plate')?.state, 'question')
      assert.strictEqual(byName.get('Palette row plate')?.question, 'Keep the old row height?')
      assert.strictEqual(byName.get('Stacked work')?.state, 'working')
      assert.strictEqual(byName.get('Stacked work')?.parent, 'change-ab01')
      assert.strictEqual(byName.get('Land me')?.state, 'landing')
      assert.deepStrictEqual(map.sources.map(source => [source.source, source.state]).toSorted(), [
        ['integrations', 'ok'],
        ['questions', 'ok'],
        ['runs', 'ok'],
        ['vcs', 'ok'],
      ])
      const wide = yield* readWith({ vcs: 'jj', owners: [] }, { windowDays: 90 })
      assert.include(
        wide.branches.map(branch => branch.name),
        'keep/old',
      )
    }),
  )

  it.effect('reports an owner that is off as unknown, never as idle work', () =>
    Effect.gen(function* () {
      const map = yield* readWith({ vcs: 'jj', owners: ['runs'] })
      assert.deepStrictEqual(
        map.sources.filter(source => source.state !== 'ok').toSorted((a, b) => a.source.localeCompare(b.source)),
        [
          { source: 'integrations', state: 'unavailable', message: 'integrations.list is off: turn on its plugin to see these states.' },
          { source: 'questions', state: 'unavailable', message: 'questions.list is off: turn on its plugin to see these states.' },
        ],
      )
      assert.strictEqual(map.branches.find(branch => branch.name === 'Stacked work')?.state, 'working')
    }),
  )

  it.effect('withholds a source the caller’s grant does not cover, without reading it', () =>
    Effect.gen(function* () {
      const map = yield* readWith({ vcs: 'jj', owners: ['runs', 'questions', 'integrations'] }).pipe(
        Effect.provideService(CallerGrant, new Set(['branchMap.read', 'vcs.log', 'runs.list'])),
      )
      assert.deepStrictEqual(
        map.sources.filter(source => source.state !== 'ok').toSorted((a, b) => a.source.localeCompare(b.source)),
        [
          { source: 'integrations', state: 'unavailable', message: 'Your access does not include integrations.list; its states show as unknown.' },
          { source: 'questions', state: 'unavailable', message: 'Your access does not include questions.list; its states show as unknown.' },
        ],
      )
      assert.notStrictEqual(map.branches.find(branch => branch.name === 'Palette row plate')?.state, 'question')
    }),
  )

  it.effect('refuses a git repository with the next step', () =>
    Effect.gen(function* () {
      const error = yield* readWith({ vcs: 'git', owners: [] }).pipe(Effect.flip)
      assert.strictEqual(error._tag, 'BranchMapUnavailable')
      assert.match(error._tag === 'BranchMapUnavailable' ? error.hint : '', /jj repository/)
    }),
  )
})
