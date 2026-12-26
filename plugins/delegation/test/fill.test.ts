import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent } from '@notrecode/kernel-test/invocation'
import { local } from '@notrecode/runtime'
import { onlyBuiltins } from '@notrecode/runtime/testing'
import { ConfigProvider, Effect, FileSystem, Layer, type Scope } from 'effect'
import { backlogList, backlogStart, BacklogFailure, type Item, type StartResult } from '../../backlog/src/contracts.ts'
import { hostMetrics, type HostMetrics } from '../../host-monitor/src/contracts.ts'
import { configResolve } from '@notrecode/runtime-contracts/config-resolve'
import { runsList, type RunSummary } from '../../runs/src/contracts.ts'
import { delegationFill } from '../src/contracts.ts'
import { delegationPlugin } from '../src/plugin.ts'

interface FillRun {
  readonly threadId: string
  readonly parked?: 'wait' | 'approval'
}

interface FillState {
  readonly runs: Array<FillRun>
  /** What `config.resolve` answers for the two settings the band is built from: `runs.minRunningTurns`, `runs.maxRunningTurns`. */
  readonly settings?: Readonly<Record<string, number | null>>
  load: number | null
  readonly ready: ReadonlyArray<{ readonly id: string; readonly tag?: string; readonly createdBy?: { readonly id: string; readonly kind: string } }>
  readonly starts: Array<string>
  readonly failOn?: string
}

const readyIds = ['aaaa', 'aaab', 'aaac', 'aaad', 'aaae', 'aaaf', 'aaag', 'aaah', 'aaaj', 'aaak'] as const

const activeRuns = (count: number): Array<FillRun> => Array.from({ length: count }, (_, index) => ({ threadId: `thread-${index}` }))

const itemOf = (id: string, tag?: string, createdBy: Item['createdBy'] = { id: 'local', kind: 'human' }): Item => ({
  id,
  title: `Item ${id}`,
  body: '',
  status: 'todo',
  priority: 'none',
  tags: tag === undefined ? [] : [tag],
  assignee: null,
  parent: null,
  project: null,
  attention: 'none',
  attentionNote: null,
  links: [],
  claim: null,
  external: null,
  budgetMicros: null,
  estimate: null,
  dueOn: null,
  rank: 0,
  revision: 1,
  createdBy,
  createdAt: 1,
  updatedAt: 1,
})

const runOf = (entry: FillRun, index: number): RunSummary => ({
  runId: `run-${index}`,
  kind: 'agent.turn',
  threadId: entry.threadId,
  state: 'running',
  reason: null,
  pendingApproval: entry.parked === 'approval' ? { key: 'approval', reason: 'waits for a person' } : null,
  pendingWait: entry.parked === 'wait' ? { key: 'wait', kind: 'event', until: null, event: null } : null,
  createdAt: 0,
  updatedAt: 0,
})

const fixture = (state: FillState) =>
  definePlugin({
    id: 'fixture-fill',
    version: '1.0.0',
    operations: [backlogList, backlogStart],
    setup: Effect.succeed([
      contribute(runsList).impl({
        name: 'fixture-fill',
        strength: 'force',
        run: () => Effect.sync(() => state.runs.map(runOf)).pipe(Effect.flatMap(rows => Effect.yieldNow.pipe(Effect.as(rows)))),
      }),
      contribute(configResolve).impl({
        name: 'fixture-fill',
        strength: 'force',
        run: input => {
          const value = state.settings?.[input.key] ?? null

          return Effect.succeed({
            key: input.key,
            value,
            source: value === null ? ('default' as const) : ('installation' as const),
            apply: 'live' as const,
            threadScoped: false,
          })
        },
      }),
      contribute(hostMetrics).impl({
        name: 'fixture-fill',
        strength: 'force',
        run: () =>
          Effect.succeed<HostMetrics>({
            host: { name: 'test-host', platform: 'test', cores: 8 },
            at: 0,
            cpuPercent: 0,
            load: state.load === null ? null : { one: state.load, five: state.load, fifteen: state.load },
            memory: null,
            disk: null,
            network: null,
            history: [],
            notrecode: [],
            threads: [],
            unavailable: [],
          }),
      }),
      contribute(backlogList).impl({
        name: 'fixture-fill',
        strength: 'force',
        run: input =>
          Effect.succeed({
            columns: [],
            // A started item is claimed, so it is no longer ready: the next fill offers the one after it.
            items: state.ready
              .filter(entry => (input.tag === undefined || entry.tag === input.tag) && !state.starts.includes(entry.id))
              .map(entry => itemOf(entry.id, entry.tag, entry.createdBy)),
          }),
      }),
      contribute(backlogStart).impl({
        name: 'fixture-fill',
        strength: 'force',
        run: input => {
          if (state.failOn === input.id) return Effect.fail(new BacklogFailure({ message: 'the item cannot start', hint: 'Fix the item, then retry.' }))
          state.starts.push(input.id)
          state.runs.push({ threadId: `thread-${input.id}` })
          return Effect.succeed({
            item: itemOf(input.id),
            threadId: `thread-${input.id}`,
            runId: `run-${input.id}`,
            workspace: null,
            reviewMode: 'off',
          } satisfies StartResult)
        },
      }),
    ]),
  })

const fillInput = (overrides: Partial<typeof delegationFill.input.Type> = {}): typeof delegationFill.input.Type => ({
  target: 12,
  loadBelow: 14,
  max: 6,
  agent: 'executor',
  ...overrides,
})

const booted = onlyBuiltins(['threads', 'runs', 'triggers', 'host-monitor'])

const session = (state: FillState, use: Effect.Effect<void, unknown, Kernel | Scope.Scope>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-fill-' })
    const runtime = local({
      project: null,
      pluginLoad: 'off',
      builtins: booted.entries,
      plugins: [delegationPlugin(), fixture(state)],
    })
    const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
    return yield* use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))), booted.named)
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), 30_000)

describe('delegation.fill', () => {
  live('starts the gap to the target, counting only running turns that are not parked or excluded', () =>
    Effect.gen(function* () {
      const state: FillState = {
        runs: [
          ...activeRuns(8),
          { threadId: 'orchestrator' },
          { threadId: 'waiting-on-event', parked: 'wait' },
          { threadId: 'waiting-on-approval', parked: 'approval' },
        ],
        load: 1.5,
        ready: readyIds.map(id => ({ id })),
        starts: [],
      }
      yield* session(
        state,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const answer = yield* kernel
            .invoke(delegationFill, fillInput({ exclude: ['orchestrator'] }))
            .pipe(withInvocation(agent('executor', { correlationId: 'test-fill' })))

          assert.deepStrictEqual(answer, {
            active: 8,
            load: 1.5,
            ready: 10,
            started: readyIds.slice(0, 4).map(id => ({ itemId: id, threadId: `thread-${id}` })),
            refused: 'none',
            failed: [],
          })
        }),
      )
    }),
  )

  live('two concurrent fills start four items in total, never eight', () =>
    Effect.gen(function* () {
      const state: FillState = {
        runs: activeRuns(8),
        load: 1,
        ready: readyIds.map(id => ({ id })),
        starts: [],
      }
      yield* session(
        state,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const call = () => kernel.invoke(delegationFill, fillInput()).pipe(withInvocation(agent('executor', { correlationId: 'test-fill-concurrent' })))
          const answers = yield* Effect.all([call(), call()], { concurrency: 2 })
          const started = answers.flatMap(answer => answer.started)

          assert.strictEqual(started.length, 4)
          assert.strictEqual(new Set(started.map(entry => entry.itemId)).size, 4)
          assert.deepStrictEqual(state.starts, readyIds.slice(0, 4))
          assert.deepStrictEqual(answers.map(answer => answer.refused).toSorted(), ['atMinimum', 'none'])
        }),
      )
    }),
  )

  live('starts only items made on this board, never an imported or tracker-synced one', () =>
    Effect.gen(function* () {
      const state: FillState = {
        runs: activeRuns(8),
        load: 1,
        ready: [
          { id: 'aaaa', createdBy: { id: 'agent-1', kind: 'agent' } },
          { id: 'aaab', tag: 'dshfiles', createdBy: { id: 'dshfiles', kind: 'service' } },
        ],
        starts: [],
      }
      yield* session(
        state,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const answer = yield* kernel.invoke(delegationFill, fillInput()).pipe(withInvocation(agent('executor', { correlationId: 'test-fill-own' })))

          assert.deepStrictEqual(answer.started, [{ itemId: 'aaaa', threadId: 'thread-aaaa' }])
          assert.strictEqual(answer.ready, 1)
          assert.deepStrictEqual(state.starts, ['aaaa'])
        }),
      )
    }),
  )

  live('with no target and no minimum, nothing starts and the answer says off', () =>
    Effect.gen(function* () {
      const state: FillState = {
        runs: activeRuns(8),
        load: 1,
        ready: readyIds.map(id => ({ id })),
        starts: [],
      }
      yield* session(
        state,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const answer = yield* kernel
            .invoke(delegationFill, { loadBelow: 14, max: 6, agent: 'executor' })
            .pipe(withInvocation(agent('executor', { correlationId: 'test-fill-off' })))

          assert.deepStrictEqual(answer.started, [])
          assert.strictEqual(answer.refused, 'off', 'the minimum is 0: nothing starts on its own')
          assert.deepStrictEqual(state.starts, [])
        }),
      )
    }),
  )

  live('the minimum starts the gap, only what a person asked for, and says so', () =>
    Effect.gen(function* () {
      const state: FillState = {
        runs: activeRuns(8),
        load: 1,
        settings: { 'runs.minRunningTurns': 10 },
        ready: [
          ...readyIds.slice(0, 1).map(id => ({ id })),
          { id: 'aaab', createdBy: { id: 'agent-1', kind: 'agent' } },
          { id: 'aaac', tag: 'dshfiles', createdBy: { id: 'dshfiles', kind: 'service' } },
        ],
        starts: [],
      }
      yield* session(
        state,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const answer = yield* kernel
            .invoke(delegationFill, { loadBelow: 14, max: 6, agent: 'executor' })
            .pipe(withInvocation(agent('executor', { correlationId: 'test-fill-minimum' })))

          // Two of the ten places are free, and only the person's item may start on its own: the agent's own item and the
          // tracker-synced one wait for a start by hand.
          assert.deepStrictEqual(answer.started, [{ itemId: 'aaaa', threadId: 'thread-aaaa' }])
          assert.deepStrictEqual(state.starts, ['aaaa'])
          assert.strictEqual(answer.refused, 'none')
          assert.strictEqual(answer.active, 8)
        }),
      )
    }),
  )

  live('a restart starts only the deficit, and a stopped start hands its place back', () =>
    Effect.gen(function* () {
      const state: FillState = {
        runs: activeRuns(8),
        load: 1,
        settings: { 'runs.minRunningTurns': 10 },
        ready: readyIds.map(id => ({ id })),
        starts: [],
      }
      yield* session(
        state,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const call = (correlationId: string) =>
            kernel.invoke(delegationFill, { loadBelow: 14, max: 6, agent: 'executor' }).pipe(withInvocation(agent('executor', { correlationId })))
          const first = yield* call('test-fill-before-restart')
          assert.deepStrictEqual(
            first.started,
            readyIds.slice(0, 2).map(id => ({ itemId: id, threadId: `thread-${id}` })),
          )

          // A restart reads the journal again: the two turns it started are working, so the band has no gap left.
          const again = yield* call('test-fill-after-restart')
          assert.deepStrictEqual(again.started, [])
          assert.strictEqual(again.refused, 'atMinimum')
          assert.strictEqual(again.active, 10)
          assert.strictEqual(state.starts.length, 2, 'no item starts twice, whatever the process did in between')

          // A start that is stopped gives its place back, and the next fill takes it: an ordinary turn, so `runs.cancel` is
          // the whole of what a stop is.
          state.runs.splice(
            state.runs.findIndex(entry => entry.threadId === 'thread-aaaa'),
            1,
          )
          const after = yield* call('test-fill-after-stop')
          assert.deepStrictEqual(
            after.started,
            readyIds.slice(2, 3).map(id => ({ itemId: id, threadId: `thread-${id}` })),
          )
        }),
      )
    }),
  )

  live('a failed backlog.start is reported in failed and the rest still start', () =>
    Effect.gen(function* () {
      const state: FillState = {
        runs: activeRuns(8),
        load: 1,
        ready: readyIds.map(id => ({ id })),
        starts: [],
        failOn: 'aaaa',
      }
      yield* session(
        state,
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const answer = yield* kernel
            .invoke(delegationFill, fillInput({ max: 2 }))
            .pipe(withInvocation(agent('executor', { correlationId: 'test-fill-failed' })))

          assert.deepStrictEqual(answer.started, [{ itemId: 'aaab', threadId: 'thread-aaab' }])
          assert.deepStrictEqual(
            answer.failed.map(entry => entry.itemId),
            ['aaaa'],
          )
          assert.include(answer.failed[0]?.message, 'the item cannot start')
          assert.deepStrictEqual(state.starts, ['aaab'])
        }),
      )
    }),
  )
})
