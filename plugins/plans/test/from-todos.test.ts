import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { todosWrite } from '@notrecode/agent-plan/contracts'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { renderOutput } from '@notrecode/runtime-contracts/render'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { type PlanDefinition, planExposures, plansFromTodos, plansGet, plansStart } from '../src/index.ts'
import { agentIn, alice, session } from './harness.ts'

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'plans.db')
})

/**
 * Each scenario boots one runtime on its own temporary home, the same boot the plans suite pays for (SQLite migrations,
 * every built-in, then a durable run drained by the run worker), so each gets 20 s.
 */
const scenario = (title: string, body: (kernel: KernelShape) => Effect.Effect<void, unknown, Kernel | SqlClient.SqlClient | Scope.Scope>) =>
  it.effect(
    title,
    () =>
      Effect.gen(function* () {
        const filename = yield* databaseFile
        yield* session({
          home: filename,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* body(kernel)
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

const threadOf = (kernel: KernelShape, title: string) => kernel.invoke(threadsCreate, { title }).pipe(withInvocation(alice))

/** The todo list one thread carries: one item done, the rest still open, in the order the agent wrote them. */
const writeTodos = (kernel: KernelShape, threadId: string) =>
  kernel
    .invoke(todosWrite, {
      threadId,
      todos: [
        { content: 'Bump effect and its peers', status: 'completed' },
        { content: 'Run the suite and fix what breaks', status: 'in_progress' },
        { content: 'Land it with the receipt', status: 'pending' },
        { content: 'Write it up for the changelog', status: 'pending' },
      ],
    })
    .pipe(withInvocation(alice))

describe('plans.fromTodos', () => {
  scenario('is a registered operation exposed on every channel', kernel =>
    Effect.gen(function* () {
      const registered = yield* kernel.operations
      const operation = registered.find(each => each.id === 'plans.fromTodos')
      assert.isDefined(operation, 'the operation the ask names is in the registry, so `notre ops list` prints it')
      assert.strictEqual(operation.kind, 'query', 'drafting changes nothing')
      const tool = planExposures.find(each => each._tag === 'Tool' && each.operation === 'plans.fromTodos')
      assert.isDefined(tool, 'one exposure declaration is what makes it an agent tool, an MCP tool and a `notre` command')
      assert.deepStrictEqual(
        tool?._tag === 'Tool' ? tool.cli?.positional : undefined,
        [{ field: 'threadId', env: 'NOTRE_THREAD_ID' }],
        'the thread is the command’s argument, like the other `notre plans` commands',
      )
    }),
  )

  it('plans show prints what a waiting approval asks', () => {
    const tool = planExposures.find(each => each._tag === 'Tool' && each.operation === 'plans.get')
    if (tool?._tag !== 'Tool' || tool.render === undefined) return assert.fail('plans.get has a render spec')
    const reason = 'The work before this approval was cut off and may be half done.\nRead the diff.'
    const output = { plan: { plan: { id: 'p1', threadId: 't1', title: 'Ship', runId: 'r1' }, run: { pendingApproval: { key: 'k', reason } }, steps: [] } }
    const lines = (renderOutput({ spec: tool.render, output })?.lines ?? []).map(line => line.text)
    assert.include(lines.join('\n'), `waiting for approval: ${reason}`)
  })

  scenario('turns three open todos into three steps, in the order they were written', kernel =>
    Effect.gen(function* () {
      const thread = yield* threadOf(kernel, 'duplicate charge')
      yield* writeTodos(kernel, thread.id)
      const draft = yield* kernel.invoke(plansFromTodos, { threadId: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual(draft.title, 'From todos: duplicate charge')
      assert.deepStrictEqual(
        draft.steps.map(step => step.do),
        ['Run the suite and fix what breaks', 'Land it with the receipt', 'Write it up for the changelog'],
        'one step per open todo, in order; the completed todo is left out',
      )
      assert.deepStrictEqual(
        draft.steps.map(step => step.condition),
        [{ _tag: 'Checks' }, { _tag: 'Checks' }, { _tag: 'Checks' }],
        'each win condition defaults to the recorded check, so no judgement is invented',
      )
      assert.strictEqual(new Set(draft.steps.map(step => step.key)).size, 3, 'every step owns its own journal key')
      const detail = yield* kernel.invoke(plansGet, { threadId: thread.id }).pipe(withInvocation(alice))
      assert.isNull(detail.plan, 'drafting starts nothing, so nothing spends')
    }),
  )

  scenario('defaults the thread to the calling agent’s thread', kernel =>
    Effect.gen(function* () {
      const thread = yield* threadOf(kernel, 'a thread the agent drafts from')
      yield* writeTodos(kernel, thread.id)
      const draft = yield* kernel.invoke(plansFromTodos, {}).pipe(withInvocation(agentIn(thread.id)))
      assert.lengthOf(draft.steps, 3)
    }),
  )

  scenario('hands up a draft plans.start accepts, so drafting spends nothing and starting stays the caller’s call', kernel =>
    Effect.gen(function* () {
      const thread = yield* threadOf(kernel, 'draft then start')
      yield* writeTodos(kernel, thread.id)
      const draft: PlanDefinition = yield* kernel.invoke(plansFromTodos, { threadId: thread.id }).pipe(withInvocation(alice))
      const started = yield* kernel.invoke(plansStart, { threadId: thread.id, plan: draft }).pipe(withInvocation(alice))
      assert.deepInclude(
        started,
        { threadId: thread.id, title: draft.title, state: 'waiting', currentStep: draft.steps[0]?.key, steps: 3 },
        'the started draft parks on its first step until a recorded check proves it',
      )
      const detail = yield* kernel.invoke(plansGet, { threadId: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual(detail.plan?.steps[0]?.state, 'waiting')
    }),
  )

  scenario('refuses a thread with no open todo, naming the two ways forward', kernel =>
    Effect.gen(function* () {
      const thread = yield* threadOf(kernel, 'nothing left to promote')
      yield* kernel
        .invoke(todosWrite, { threadId: thread.id, todos: [{ content: 'Bump effect and its peers', status: 'completed' }] })
        .pipe(withInvocation(alice))
      const refused = yield* Effect.flip(kernel.invoke(plansFromTodos, { threadId: thread.id }).pipe(withInvocation(alice)))
      assert.strictEqual(refused._tag, 'PlansRefused')
      const hint = refused._tag === 'PlansRefused' ? refused.hint : ''
      assert.include(hint, 'todos.write', 'the first way forward: write the todos')
      assert.include(hint, 'plans.start', 'the second way forward: pass the steps')
    }),
  )
})
