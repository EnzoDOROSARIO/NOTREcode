// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, Layer } from 'effect'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'

/**
 * The results card under a `checks.run` tool row (`ui/results-card.js`) on the plugin UI API v2, mounted as the page
 * mounts it, with every call it makes recorded: a missing receipt says what to do, "Run again" runs the checks, and
 * "Ask to fix" posts the failure with its diff and excerpt and starts one turn. The producer's declaration is asserted
 * in `project-checks.test.ts`; `apps/web/test/checks-card.effect.test.ts` draws the receipt itself.
 */

const services = Layer.provideMerge(temporaryDatabase('results-card-ui.db'), NodeServices.layer)

const card = { slot: 'timeline.card:checks.run', id: 'project-checks.results-card', module: 'ui/results-card.js' }

const receipt = {
  id: 'rc-1',
  status: 'failed',
  summary: '1 of 1 checks failed',
  durationMs: 1200,
  results: [
    {
      checkId: 'test',
      label: 'Unit tests',
      status: 'failed',
      required: true,
      exitCode: 1,
      durationMs: 1200,
      output: '',
      tests: {
        tests: { passed: 0, failed: 1, skipped: 0, total: 1 },
        failures: [
          {
            file: 'src/cart/pricing.test.ts',
            name: 'applies a coupon only once',
            message: 'expected 840 to be 420',
            location: 'src/cart/pricing.test.ts:9',
            diff: [
              { kind: 'expected', text: '  "discount": 420' },
              { kind: 'actual', text: '  "discount": 840' },
            ],
            excerpt: [{ line: 9, text: 'expect(total.discount).toBe(420)', failing: true }],
          },
        ],
      },
    },
  ],
}

const click = (element: Element | null | undefined) => {
  if (element instanceof HTMLElement) element.click()
}

describe('the checks card’s calls on Effect UI', () => {
  it.live('says what to do without a receipt, runs the checks again, and asks the agent to fix a failure once', () =>
    Effect.gen(function* () {
      const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
      const { mount } = yield* pluginSlots({
        plugin: 'project-checks',
        folder: 'plugins/project-checks',
        modules: [card],
        fixtures: [],
        invokeById: (operation, input) => {
          calls.push({ operation, input })
          if (operation === 'checks.get') return Effect.fail({ message: 'No checks.run result for call-1 in this thread', hint: 'Run the checks again.' })
          if (operation === 'checks.run') return Effect.succeed(receipt)
          if (operation === 'messages.send') return Effect.succeed({ id: 'm-1' })
          if (operation === 'agent.run') return Effect.succeed({ runId: 'r-1', state: 'running' })
          return Effect.fail({ message: `${operation} is not part of this test` })
        },
      })
      const shown = yield* mount(card, { threadId: 't5', callId: 'call-1' })
      yield* appeared(shown, '[role="alert"]', 'No checks.run result for call-1 in this thread. Run the checks again.')
      assert.deepStrictEqual(calls, [{ operation: 'checks.get', input: { threadId: 't5', callId: 'call-1' } }])

      click(yield* appeared(shown, 'button', 'Run again'))
      yield* appeared(shown, 'section[data-project-checks="card"] strong', '✗ 1 of 1 checks failed · 1.2s')
      assert.deepStrictEqual(calls.at(-1), { operation: 'checks.run', input: { threadId: 't5' } })
      assert.isNull(shown.querySelector('[role="alert"]'), 'a receipt clears the error')

      click(shown.querySelector('[data-check="test"] button[aria-expanded="false"]'))
      click(yield* appeared(shown, '[data-failure="0"] button', 'Ask to fix'))
      yield* appeared(shown, '[data-failure="0"] button', 'Sent')
      const sent = calls.filter(call => call.operation === 'messages.send')
      assert.lengthOf(sent, 1)
      const text = JSON.stringify(sent[0]?.input)
      for (const line of ['src/cart/pricing.test.ts', 'applies a coupon only once', '-   \\"discount\\": 420', '+   \\"discount\\": 840', '9|', 'checks_run'])
        assert.include(text, line)
      assert.deepStrictEqual(
        calls.filter(call => call.operation === 'agent.run'),
        [{ operation: 'agent.run', input: { threadId: 't5' } }],
        'one turn started on the thread',
      )
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
