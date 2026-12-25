import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { contribute } from '@notrecode/kernel/contribution'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runKind, runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, Layer, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { agentChildren, delegationChildThreads, delegationThreadSubagents, delegationTurnChildren, delegationUnresolved } from '../src/contracts.ts'
import { delegationPlugin } from '../src/plugin.ts'

/**
 * One `agent.delegate` call records all its children at one time, so a batch is always a tie. Its children keep the order
 * the coordinator named them in, not the order of their random thread ids.
 */

const parent = 'coordinator'
const at = 1_000

/** Names whose alphabetical order is neither the written order nor its reverse. */
const names = ['mango', 'apple', 'zebra', 'cedar', 'tiger', 'birch', 'whale', 'delta']
const threads = names.map(name => `child-${name}`)
const runIds = names.map(name => `run-${name}`)

/** What the agent loop asks each step, as far as this test needs it. */
const inject = defineOperation({
  id: 'agent.context.inject',
  kind: 'query',
  description: 'Collect a step’s context.',
  input: Schema.Struct({ threadId: Schema.String, agent: Schema.String, step: Schema.Int }),
  output: Schema.Array(Schema.Struct({ kind: Schema.String, key: Schema.String, text: Schema.String, source: Schema.String })),
})

const fixture = definePlugin({
  id: 'fixture-runs',
  version: '1.0.0',
  operations: [inject],
  setup: Effect.succeed([
    contribute(inject).impl({ name: 'empty', strength: 'default', run: () => Effect.succeed([]) }),
    ...runKind({
      kind: 'fixture.turn',
      description: 'A turn.',
      input: Schema.Json,
      output: Schema.Json,
      startOperation: 'agent.run',
      run: input => Effect.succeed(input),
    }),
  ]),
})

const run = (input: { readonly id: string; readonly thread: string; readonly state: string }) => ({
  run_id: input.id,
  kind: 'fixture.turn',
  thread_id: input.thread,
  input: '{}',
  snapshot: JSON.stringify({
    value: input.state,
    context: { runId: input.id, pendingApproval: null, approvalRequests: 0, reason: input.state === 'failed' ? 'it broke' : null },
  }),
  state: input.state,
  pin_identity: 'pin',
  pin_plugins: '[]',
  created_at: at,
  updated_at: at,
  last_activity_at: at,
})

/** A batch of children in one state, delegated by the turn `turn-1`; `turnRecorded` says whether that turn has a run. */
const batch = (input: { readonly state: 'running' | 'failed'; readonly turnRecorded: boolean }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    if (input.turnRecorded) yield* sql`INSERT INTO runs ${sql.insert(run({ id: 'turn-1', thread: parent, state: 'running' }))}`
    yield* Effect.forEach(names, name =>
      Effect.andThen(
        sql`INSERT INTO runs ${sql.insert(run({ id: `run-${name}`, thread: `child-${name}`, state: input.state }))}`,
        sql`INSERT INTO delegations ${sql.insert({
          child_thread: `child-${name}`,
          parent_thread: parent,
          run_id: `run-${name}`,
          agent: 'worker',
          title: name,
          task: 'a task',
          depth: 1,
          created_at: at,
          reported_at: 1,
          parent_run: 'turn-1',
        })}`,
      ),
    )
  })

/** The sweeps are off: only what a test asks for reads the children. */
const withKernel = <A, E>(use: (kernel: KernelShape) => Effect.Effect<A, E, SqlClient.SqlClient>) =>
  Effect.flatMap(
    makeKernelWithBus([threadsPlugin, runsPlugin(), fixture, delegationPlugin({ stalledMinutes: 0, limitResume: { enabled: false }, injectSettled: true })]),
    use,
  ).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)))

describe('children of one delegate call keep the order they were named in', () => {
  it.live('agent.children, all of them and the newest few', () =>
    withKernel(kernel =>
      Effect.gen(function* () {
        yield* batch({ state: 'failed', turnRecorded: true })
        const all = yield* kernel.invoke(agentChildren, { threadId: parent })
        const newest = yield* kernel.invoke(agentChildren, { threadId: parent, limit: 3 })
        assert.deepStrictEqual(
          { all: all.map(child => child.threadId), newest: newest.map(child => child.threadId) },
          { all: threads, newest: threads.slice(-3) },
        )
      }),
    ),
  )

  it.live('delegation.childThreads, all of them and the newest few', () =>
    withKernel(kernel =>
      Effect.gen(function* () {
        yield* batch({ state: 'failed', turnRecorded: true })
        const all = yield* kernel.invoke(delegationChildThreads, { threadId: parent, limit: 100 })
        const newest = yield* kernel.invoke(delegationChildThreads, { threadId: parent, limit: 3 })
        assert.deepStrictEqual({ all: all.threads, newest: newest.threads }, { all: threads, newest: threads.slice(-3) })
      }),
    ),
  )

  it.live('delegation.unresolved', () =>
    withKernel(kernel =>
      Effect.gen(function* () {
        yield* batch({ state: 'failed', turnRecorded: true })
        const open = yield* kernel.invoke(delegationUnresolved, { threadId: parent })
        assert.deepStrictEqual(
          open.map(child => child.threadId),
          threads,
        )
      }),
    ),
  )

  it.live('the settled children a coordinator is told about in its next step', () =>
    withKernel(kernel =>
      Effect.gen(function* () {
        yield* batch({ state: 'failed', turnRecorded: true })
        const entries = yield* kernel.invoke(inject, { threadId: parent, agent: 'build', step: 1 })
        assert.deepStrictEqual(
          entries.filter(entry => entry.kind === 'child-settled').map(entry => entry.key),
          runIds,
        )
      }),
    ),
  )

  for (const state of ['running', 'failed'] as const) {
    it.live(`delegation.threadSubagents, ${state}`, () =>
      withKernel(kernel =>
        Effect.gen(function* () {
          yield* batch({ state, turnRecorded: true })
          const card = yield* kernel.invoke(delegationThreadSubagents, { threadId: parent })
          // The card draws a bounded number of settled ones: those are the first of the batch, in its order.
          assert.isAbove(card.rows.length, 2)
          assert.deepStrictEqual(
            card.rows.map(row => row.id),
            runIds.slice(0, card.rows.length),
          )
        }),
      ),
    )
  }

  for (const turnRecorded of [true, false]) {
    it.live(`delegation.turnChildren, ${turnRecorded ? 'the turn has a run' : 'the turn has no run'}`, () =>
      withKernel(kernel =>
        Effect.gen(function* () {
          yield* batch({ state: 'failed', turnRecorded })
          const children = yield* kernel.invoke(delegationTurnChildren, { threadId: parent, runId: 'turn-1' })
          assert.deepStrictEqual(
            children.map(child => child.id),
            runIds,
          )
        }),
      ),
    )
  }
})
