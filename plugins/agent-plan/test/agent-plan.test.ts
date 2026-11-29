import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { type UiContribution, uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { PluginUi } from '@maocode/docklayout/sources'
import { contribute, definePlugin, type Invocation, makeKernel, withInvocation } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import type { PlanItem } from '../src/contracts.ts'
import { agentPlanPlugin, todosGet, todosWrite } from '../src/index.ts'
import { PlanProgress, type PlanWrite } from '../src/progress.ts'

const { elapsed, label, lineage, progress } = PlanProgress

const item = (content: string, status: PlanItem['status']): PlanItem => ({ content, status })
const write = (time: number, ...todos: ReadonlyArray<PlanItem>): PlanWrite => ({ time, todos })
const inThread = (thread: string): Invocation => ({ participant: { id: 'agent:coder', kind: 'agent' }, scope: { thread }, correlationId: thread })

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'plan.db')
})

/** The `tools.exposed` base the mcp plugin provides, so the exposure marks load without it. */
const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

/**
 * The producer asks for the Effect UI body (`version: 2`, mounted in apps/web/test/agent-plan-chip.effect.test.ts); the
 * same module still answers the v1 Foldkit body, which is what a rollback of that declaration serves and what this
 * headless test drives.
 */
const asRolledBack = (entries: ReadonlyArray<UiContribution>): ReadonlyArray<UiContribution> =>
  entries.map(entry => {
    assert.deepNestedInclude(entry, { 'source.version': 2 }, `${entry.id} asks for the Effect UI body`)
    return entry.source._tag === 'Module' ? { ...entry, source: { _tag: 'Module', path: entry.source.path } } : entry
  })

describe('plan progress (ported from @dshfiles/agent-plan)', () => {
  it('times each step from the writes that started and finished it and points at the active step', () => {
    const writes = [write(1_000, item('a', 'in_progress'), item('b', 'pending')), write(4_000, item('a', 'completed'), item('b', 'in_progress'))]
    const plan = progress(writes[1]?.todos ?? [], writes)
    assert.deepStrictEqual(plan.steps[0], { content: 'a', status: 'completed', startedAt: 1_000, completedAt: 4_000 })
    assert.deepStrictEqual(plan.steps[1], { content: 'b', status: 'in_progress', startedAt: 4_000, completedAt: null })
    assert.strictEqual(plan.current, 2)
    assert.strictEqual(label(plan), 'Step 2 of 2')
    assert.strictEqual(elapsed(plan.steps[1] ?? plan.steps[0]!, 10_000), 6_000)
  })

  it('times a step that jumped straight to completed from the write before and reports a finished plan', () => {
    const writes = [write(1_000, item('a', 'pending')), write(3_000, item('a', 'completed'))]
    const plan = progress(writes[1]?.todos ?? [], writes)
    assert.deepStrictEqual(plan.steps[0], { content: 'a', status: 'completed', startedAt: 1_000, completedAt: 3_000 })
    assert.isTrue(plan.done)
    assert.strictEqual(label(plan), '1 of 1 done')
    assert.strictEqual(label(progress([], [])), 'No plan')
  })

  it('follows a plan back across rewrites until an unrelated or restarted one', () => {
    const writes = [
      write(1, item('old', 'completed')),
      write(2, item('a', 'in_progress'), item('b', 'pending')),
      write(3, item('a', 'completed'), item('b', 'in_progress')),
      write(4, item('a', 'completed'), item('b', 'completed'), item('c', 'pending')),
    ]
    assert.deepStrictEqual(
      lineage(writes, 3).map(entry => entry.time),
      [2, 3, 4],
    )
    // The same plan started over (a step moves back to pending) starts fresh.
    const restarted = [...writes, write(5, item('a', 'pending'), item('b', 'pending'))]
    assert.deepStrictEqual(
      lineage(restarted, 4).map(entry => entry.time),
      [5],
    )
  })
})

describe('todos operations', () => {
  it.effect('records the calling thread’s plan with timing from the clock, keeps threads apart and survives a restart', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* TestClock.setTime(10_000)
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([agentPlanPlugin()])
        const first = yield* kernel
          .invoke(todosWrite, { todos: [item('Read the code', 'in_progress'), item('Fix the bug', 'pending')] })
          .pipe(withInvocation(inThread('t1')))
        assert.deepInclude(first, { threadId: 't1', writes: 1, label: 'Step 1 of 2', current: 1, done: false })
        yield* TestClock.setTime(25_000)
        const second = yield* kernel
          .invoke(todosWrite, { todos: [item('Read the code', 'completed'), item('Fix the bug', 'in_progress')] })
          .pipe(withInvocation(inThread('t1')))
        assert.deepStrictEqual(
          second.steps.map(step => [step.content, step.status, step.elapsedMs]),
          [
            ['Read the code', 'completed', 15_000],
            ['Fix the bug', 'in_progress', 0],
          ],
        )
        assert.deepInclude(yield* kernel.invoke(todosGet, { threadId: 't2' }), { writes: 0, label: 'No plan', steps: [] })
        const noThread = yield* Effect.flip(kernel.invoke(todosGet, {}))
        assert.strictEqual(noThread._tag, 'NoThread')
      }).pipe(Effect.provide(node({ filename })))

      yield* TestClock.setTime(40_000)
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([agentPlanPlugin()])
        const reread = yield* kernel.invoke(todosGet, { threadId: 't1' })
        assert.deepInclude(reread, { writes: 2, label: 'Step 2 of 2', updatedAt: 25_000 })
        assert.strictEqual(reread.steps[1]?.elapsedMs, 15_000, 'a running step counts up to now')
        const untimed = yield* makeKernel([agentPlanPlugin({ stepTiming: false })])
        assert.deepStrictEqual(
          (yield* untimed.invoke(todosGet, { threadId: 't1' })).steps.map(step => step.elapsedMs),
          [null, null],
        )
      }).pipe(Effect.provide(node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses an empty step or a plan over the step limit at the boundary', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([agentPlanPlugin()])
        const empty = yield* Effect.flip(kernel.invokeEncoded(todosWrite.id, { threadId: 't1', todos: [{ content: '  ', status: 'pending' }] }))
        assert.strictEqual(empty._tag, 'InvalidInput')
        const tooMany = Array.from({ length: 51 }, (_, index) => ({ content: `step ${String(index)}`, status: 'pending' }))
        assert.strictEqual((yield* Effect.flip(kernel.invokeEncoded(todosWrite.id, { threadId: 't1', todos: tooMany })))._tag, 'InvalidInput')
      }).pipe(Effect.provide(node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('keeps every input JSON-Schema encodable, so agents and MCP get the operations as tools', () => {
    for (const operation of [todosWrite, todosGet]) {
      const document = Schema.toJsonSchemaDocument(operation.input)
      assert.isTrue(Schema.is(Schema.Record(Schema.String, Schema.Json))(document.schema), operation.id)
    }
  })
})

describe('pinned step (Foldkit module in the thread header)', () => {
  it.live('is contributed to thread.header.actions, loads the thread’s plan when it starts and reloads when opened', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([exposureBase, layoutPlugin(), agentPlanPlugin()])
        yield* kernel.invoke(todosWrite, { threadId: 't1', todos: [item('Read', 'completed'), item('Fix the rounding bug', 'in_progress')] })
        const entries = yield* kernel.invoke(uiContributions, {})
        assert.deepInclude(
          entries.map(entry => ({ id: entry.id, plugin: entry.plugin })),
          { id: 'agent-plan.pinned-step', plugin: 'agent-plan' },
        )
        const registry = createRegistry()
        PluginUi.registerContributions({
          registry,
          entries: asRolledBack(entries),
          builtins: {},
          invoke: (operation, input) => kernel.invoke(operation, input),
        })
        const body = yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'thread.header.actions', id: 'agent-plan.pinned-step' })))
        assert.isDefined(body)
        const started = Option.getOrThrow(body?.init({ threadId: 't1' }) ?? Option.none())
        assert.deepStrictEqual(started.state, { open: false, plan: null, error: null })
        const [loaded] = yield* Effect.forEach(started.commands, command => command.effect)
        assert.deepInclude(loaded, { _tag: 'Loaded' })
        const shown = Option.getOrThrow(body?.update(started.state, loaded, { threadId: 't1' }) ?? Option.none())
        assert.deepNestedInclude(shown, { 'state.plan.label': 'Step 2 of 2', 'state.plan.current': 2 })

        const opened = Option.getOrThrow(body?.update(shown.state, { _tag: 'Toggled' }, { threadId: 't1' }) ?? Option.none())
        assert.nestedPropertyVal(opened, 'state.open', true)
        assert.lengthOf(opened.commands, 1, 'opening reloads the plan')
        assert.isTrue(
          Option.isNone(body?.update(shown.state, { _tag: 'Loaded', plan: 3 }, { threadId: 't1' }) ?? Option.none()),
          'a foreign message is refused',
        )

        // A thread with no plan answers an empty plan; a failing call becomes a Failed message with a recovery step.
        const other = Option.getOrThrow(body?.init({ threadId: 't2' }) ?? Option.none())
        const [none] = yield* Effect.forEach(other.commands, command => command.effect)
        assert.deepInclude(none, { _tag: 'Loaded' })
        const offline = createRegistry()
        PluginUi.registerContributions({
          registry: offline,
          entries: asRolledBack(entries),
          builtins: {},
          // The page lost its server: ui.module still answers (cached here), every other call fails.
          invoke: (operation, input) => (operation.id === 'ui.module' ? kernel.invoke(operation, input) : Effect.fail(new Error('connection lost'))),
        })
        const offlineBody = yield* Effect.promise(() => offline.load(slotItemKey({ slot: 'thread.header.actions', id: 'agent-plan.pinned-step' })))
        const broken = Option.getOrThrow(offlineBody?.init({ threadId: 't1' }) ?? Option.none())
        const [failed] = yield* Effect.forEach(broken.commands, command => command.effect)
        assert.deepStrictEqual(failed, { _tag: 'Failed', error: 'connection lost. Retry by opening the plan again.' })
      }).pipe(Effect.provide(node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
