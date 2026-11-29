// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, Layer } from 'effect'
import { appeared } from './fixtures/appeared.ts'
import { pluginSlots } from './fixtures/plugin-slots.ts'

/**
 * The agent plan's pinned step on the plugin UI API v2 (`plans/30-effect-ui.md`, phase 2b), mounted as the page mounts
 * it (`fixtures/plugin-slots.ts`); the plugin's own test asserts its producer asks for `version: 2`.
 */

const services = Layer.provideMerge(temporaryDatabase('agent-plan-chip.db'), NodeServices.layer)

const chip = { slot: 'thread.header.actions', id: 'agent-plan.pinned-step', module: 'ui/pinned-step.js' }

const plan = {
  label: 'Step 2 of 3',
  total: 3,
  current: 2,
  done: false,
  steps: [
    { content: 'Read the bug', status: 'completed', elapsedMs: 4000 },
    { content: 'Fix the bug', status: 'in_progress', elapsedMs: 12000 },
    { content: 'Prove it', status: 'pending', elapsedMs: null },
  ],
}

const slots = pluginSlots({
  plugin: 'agent-plan',
  folder: 'plugins/agent-plan',
  modules: [chip],
  fixtures: [{ operation: 'todos.get', reply: { ok: true, output: plan } }],
})

describe('the pinned plan step on Effect UI', () => {
  it.effect('names the current step and how long it ran, and opens the whole plan', () =>
    Effect.gen(function* () {
      const { mount } = yield* slots
      const shown = yield* mount(chip, { threadId: 't-1' })
      const button = yield* appeared(shown, '[data-agent-plan="pinned"] button', 'Step 2 of 3 · Fix the bug · 12s')
      assert.strictEqual(button.getAttribute('aria-expanded'), 'false')
      if (button instanceof HTMLElement) button.click()
      yield* appeared(shown, 'ol[aria-label="Plan steps"] [data-status="pending"]')
      assert.deepStrictEqual(
        [...shown.querySelectorAll('ol li')].map(row => row.getAttribute('data-status')),
        ['completed', 'in_progress', 'pending'],
      )
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
