// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, Layer } from 'effect'
import { appeared } from './fixtures/appeared.ts'
import { pluginSlots } from './fixtures/plugin-slots.ts'

/**
 * The project checks results card on the plugin UI API v2 (`plans/30-effect-ui.md`, phase 2b), mounted as the page
 * mounts it (`fixtures/plugin-slots.ts`); the plugin's own test drives the same rules through the v1 body and asserts
 * its producer asks for `version: 2`.
 */

const services = Layer.provideMerge(temporaryDatabase('checks-card.db'), NodeServices.layer)

const card = { slot: 'timeline.card:checks.run', id: 'project-checks.results-card', module: 'ui/results-card.js' }

const receipt = {
  id: 'rc-1',
  status: 'failed',
  summary: '1 of 2 checks failed',
  durationMs: 4200,
  results: [
    { checkId: 'lint', label: 'Lint', status: 'passed', required: true, exitCode: 0, durationMs: 900, output: '', tests: null },
    {
      checkId: 'test',
      label: 'Tests',
      status: 'failed',
      required: true,
      exitCode: 1,
      durationMs: 3300,
      output: '',
      tests: {
        tests: { passed: 4, failed: 1, skipped: 0, total: 5 },
        failures: [
          {
            file: 'src/add.test.ts',
            name: 'adds',
            message: 'expected 3 to be 4',
            location: 'src/add.test.ts:7',
            diff: [
              { kind: 'expected', text: '4' },
              { kind: 'actual', text: '3' },
            ],
          },
        ],
        byFile: [{ file: 'src/add.test.ts', status: 'failed', tests: 5, failed: 1, skipped: 0, durationMs: 120 }],
      },
    },
  ],
}

const slots = pluginSlots({
  plugin: 'project-checks',
  folder: 'plugins/project-checks',
  modules: [card],
  fixtures: [
    { operation: 'checks.get', reply: { ok: true, output: receipt } },
    { operation: 'messages.send', reply: { ok: true, output: { id: 'm-1' } } },
    { operation: 'agent.run', reply: { ok: true, output: { runId: 'r-1', state: 'running' } } },
  ],
})

const click = (element: Element | null) => {
  if (element instanceof HTMLElement) element.click()
}

describe('the checks card on Effect UI', () => {
  it.effect('shows the receipt, opens a failed check to its files and diff, and asks the agent to fix the failure once', () =>
    Effect.gen(function* () {
      const { mount } = yield* slots
      const shown = yield* mount(card, { threadId: 't-1', callId: 'call-1' })
      const summary = yield* appeared(shown, 'section[data-project-checks="card"] strong')
      yield* appeared(shown, '[data-check="test"][data-status="failed"]')
      assert.strictEqual(summary.textContent, '✗ 1 of 2 checks failed · 4.2s')
      click(shown.querySelector('[data-check="test"] button[aria-expanded="false"]'))
      yield* appeared(shown, '[data-file="src/add.test.ts"]')
      assert.deepStrictEqual(
        [...shown.querySelectorAll('[data-diff]')].map(line => line.textContent),
        ['- 4', '+ 3'],
      )
      const ask = [...shown.querySelectorAll('button')].find(button => button.textContent === 'Ask to fix')
      click(ask ?? null)
      // Sent once: the button stays disabled, so a second press cannot post the failure again.
      const sent = yield* appeared(shown, '[data-failure="0"] button', 'Sent')
      assert.isTrue(sent instanceof HTMLButtonElement && sent.disabled)
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
