// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, Layer } from 'effect'
import { appeared } from './fixtures/appeared.ts'
import { pluginSlots } from './fixtures/plugin-slots.ts'

/**
 * The artifacts plugin's page and diagram card on the plugin UI API v2 (`plans/30-effect-ui.md`, phase 2b), mounted as
 * the page mounts it (`fixtures/plugin-slots.ts`); the plugin's own test asserts its producer asks for `version: 2`.
 */

const services = Layer.provideMerge(temporaryDatabase('artifacts-card.db'), NodeServices.layer)

const card = { slot: 'timeline.card:artifacts.put', id: 'artifacts.render-card', module: 'ui/render-card.js' }

/** The tool row's result names the stored artifact; `artifacts.get` answers its text. */
const slots = (stored: { readonly mediaType: string; readonly name: string | null }) =>
  pluginSlots({
    plugin: 'artifacts',
    folder: 'plugins/artifacts',
    modules: [card],
    fixtures: [
      {
        operation: 'messages.list',
        reply: {
          ok: true,
          output: { messages: [{ parts: [{ _tag: 'ToolResult', callId: 'call-1', output: { id: 'a-1', ...stored }, isError: false }] }] },
        },
      },
      { operation: 'artifacts.get', reply: { ok: true, output: { text: '<h1>Plan</h1>', truncated: false } } },
    ],
  })

describe('the artifacts card on Effect UI', () => {
  it.effect('an HTML artifact draws in a sandboxed frame with no same origin, captioned with its name', () =>
    Effect.gen(function* () {
      const { mount } = yield* slots({ mediaType: 'text/html', name: 'plan.html' })
      const figure = yield* appeared(yield* mount(card, { threadId: 't-1', callId: 'call-1' }), 'figure[data-artifact-card="html"]')
      const frame = figure.querySelector('iframe')
      assert.strictEqual(frame?.getAttribute('sandbox'), 'allow-scripts')
      assert.include(frame?.getAttribute('srcdoc') ?? '', "default-src 'none'")
      assert.include(frame?.getAttribute('srcdoc') ?? '', '<h1>Plan</h1>')
      assert.strictEqual(figure.querySelector('figcaption')?.textContent, 'plan.html')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
