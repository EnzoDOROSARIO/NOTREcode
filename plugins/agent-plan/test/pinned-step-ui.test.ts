// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, makeKernel } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { node } from '@maocode/storage-sqlite/node'
import { Effect, Layer, Queue, type Schema } from 'effect'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'
import type { PlanItem } from '../src/contracts.ts'
import { agentPlanPlugin, todosWrite } from '../src/index.ts'

/**
 * The pinned plan step in the thread header (`ui/pinned-step.js`) on the plugin UI API v2, mounted as the page mounts
 * it and reading the real plugin: it loads the thread's plan when it starts and again when opened, and a failed read is
 * a retry control. The producer's declaration is asserted in `agent-plan.test.ts`.
 */

const database = Layer.mergeAll(node({ filename: ':memory:' }), NodeServices.layer)

const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const item = (content: string, status: PlanItem['status']): PlanItem => ({ content, status })

const chip = { slot: 'thread.header.actions', id: 'agent-plan.pinned-step', module: 'ui/pinned-step.js' }

type InvokeById = (operation: string, input: Schema.Json) => Effect.Effect<unknown, unknown>

const chipOf = (invokeById: InvokeById) => pluginSlots({ plugin: 'agent-plan', folder: 'plugins/agent-plan', modules: [chip], fixtures: [], invokeById })

const click = (element: Element) => {
  if (element instanceof HTMLElement) element.click()
}

describe('the pinned plan step on Effect UI', () => {
  it.live('loads the thread’s plan when it starts, reloads it when opened, and pins nothing for a thread without one', () =>
    Effect.gen(function* () {
      // The real plugin, its own UI off: the chip under test is served by the fixture.
      const kernel = yield* makeKernel([exposureBase, agentPlanPlugin({ pinnedStep: false })])
      yield* kernel.invoke(todosWrite, { threadId: 't1', todos: [item('Read', 'completed'), item('Fix the rounding bug', 'in_progress')] })
      const reads = yield* Queue.unbounded<unknown>()
      const shown = yield* chipOf((operation, input) =>
        kernel.invokeEncoded(operation, input).pipe(Effect.tap(() => (operation === 'todos.get' ? Queue.offer(reads, input) : Effect.void))),
      )
      const pinned = yield* shown.mount(chip, { threadId: 't1' })
      const button = yield* appeared(pinned, '[data-agent-plan="pinned"] button', /^Step 2 of 2 · Fix the rounding bug/u)
      assert.deepStrictEqual(yield* Queue.take(reads), { threadId: 't1' })
      click(button)
      assert.deepStrictEqual(yield* Queue.take(reads), { threadId: 't1' }, 'opening reloads the plan')
      yield* appeared(pinned, 'ol[aria-label="Plan steps"] [data-status="in_progress"]')

      const other = yield* shown.mount(chip, { threadId: 't2' })
      yield* appeared(other, '[data-agent-plan="empty"]')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )

  it.live('turns a failed read into a retry that says why', () =>
    Effect.gen(function* () {
      const shown = yield* chipOf(() => Effect.fail(new Error('connection lost')))
      const pinned = yield* shown.mount(chip, { threadId: 't1' })
      const button = yield* appeared(pinned, '[data-agent-plan="pinned"] button', 'Plan unavailable — retry')
      assert.strictEqual(button.getAttribute('title'), 'connection lost. Retry by opening the plan again. Click to retry.')
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})
