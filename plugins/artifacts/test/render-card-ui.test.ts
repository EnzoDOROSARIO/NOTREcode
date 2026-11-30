// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type KernelShape, withInvocation } from '@maocode/kernel'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Layer } from 'effect'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'
import { artifactsPut } from '../src/contracts.ts'
import { alice, artifactsKernel, scratch } from './harness.ts'

/**
 * The page and diagram card under an `artifacts.put` tool row (`ui/render-card.js`) on the plugin UI API v2, mounted as
 * the page mounts it and reading the real plugin: it draws stored HTML and Mermaid in a sandboxed frame and nothing for
 * any other artifact or call. The producer's declaration is asserted in `render-card.test.ts`.
 */

const services = Layer.provideMerge(temporaryDatabase('render-card-ui.db'), NodeServices.layer)

const card = { slot: 'timeline.card:artifacts.put', id: 'artifacts.render-card', module: 'ui/render-card.js' }

/** Stores `text` as an artifact the way an agent's tool call does, and posts the tool result the agent loop would. */
const shown = (kernel: KernelShape, thread: string, callId: string, input: { readonly text: string; readonly mediaType: string; readonly name?: string }) =>
  Effect.gen(function* () {
    const artifact = yield* kernel.invoke(artifactsPut, { ...input, thread })
    yield* kernel.invoke(messagesSend, {
      thread,
      parts: [
        { _tag: 'ToolCall', callId, tool: 'artifacts.put', input: { text: input.text, mediaType: input.mediaType } },
        { _tag: 'ToolResult', callId, output: { id: artifact.id, mediaType: artifact.mediaType, name: artifact.name }, isError: false },
      ],
    })
  })

describe('page and diagram cards on Effect UI', () => {
  it.live('draws stored HTML and Mermaid in a sandboxed frame and nothing for other artifacts', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      // The real plugin, its own cards off: the card under test is served by the fixture.
      const kernel = yield* artifactsKernel({ scratch: dir, artifacts: { cards: false } })
      const thread = yield* kernel.invoke(threadsCreate, { title: 'explain' }).pipe(withInvocation(alice))
      yield* Effect.gen(function* () {
        yield* shown(kernel, thread.id, 'call-html', { text: '<h1>Plan</h1>', mediaType: 'text/html', name: 'plan.html' })
        yield* shown(kernel, thread.id, 'call-diagram', { text: 'graph TD; A-->B', mediaType: 'text/vnd.mermaid' })
        yield* shown(kernel, thread.id, 'call-notes', { text: 'just notes', mediaType: 'text/plain' })
      }).pipe(withInvocation(alice))
      const { mount } = yield* pluginSlots({
        plugin: 'artifacts',
        folder: 'plugins/artifacts',
        modules: [card],
        fixtures: [],
        invokeById: (operation, input) => kernel.invokeEncoded(operation, input).pipe(withInvocation(alice)),
      })
      const draw = (callId: string) => mount(card, { threadId: thread.id, callId })

      const html = yield* appeared(yield* draw('call-html'), 'figure[data-artifact-card="html"]')
      assert.strictEqual(html.querySelector('figcaption')?.textContent, 'plan.html')
      const diagram = yield* appeared(yield* draw('call-diagram'), 'figure[data-artifact-card="mermaid"]')
      assert.include(diagram.querySelector('iframe')?.getAttribute('srcdoc') ?? '', 'graph TD; A--&gt;B')
      assert.strictEqual(diagram.querySelector('iframe')?.getAttribute('sandbox'), 'allow-scripts')
      yield* appeared(yield* draw('call-notes'), '[data-artifact-card="none"]')
      yield* appeared(yield* draw('call-unknown'), '[data-artifact-card="none"]')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
