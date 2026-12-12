// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type KernelShape, withInvocation } from '@notrecode/kernel'
import { temporaryDatabase } from '@notrecode/kernel-test/database'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Layer } from 'effect'
import { appeared } from '../../../apps/web/test/fixtures/appeared.ts'
import { pluginSlots } from '../../../apps/web/test/fixtures/plugin-slots.ts'
import { artifactsPut } from '../src/contracts.ts'
import { alice, artifactsKernel, scratch } from './harness.ts'

/**
 * The page and diagram card under an `artifacts.put` tool row (`ui/render-card.js`) on the plugin UI API, mounted as
 * the page mounts it and reading the real plugin: it draws stored HTML and Mermaid in a sandboxed frame and nothing for
 * any other artifact or call. The producer's declaration is asserted in `render-card.test.ts`.
 */

const services = Layer.provideMerge(temporaryDatabase('render-card-ui.db'), NodeServices.layer)

/** Resolves once `selector` no longer matches inside `element`. */
const gone = (element: Element, selector: string) =>
  Effect.callback<void>(resume => {
    const find = () => element.querySelector(selector) !== null
    if (!find()) return resume(Effect.void)
    const observer = new MutationObserver(() => {
      if (find()) return
      observer.disconnect()
      resume(Effect.void)
    })
    observer.observe(element, { subtree: true, childList: true, attributes: true })
    return Effect.sync(() => observer.disconnect())
  })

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

      const root = yield* draw('call-html')
      const html = yield* appeared(root, 'figure[data-artifact-card="html"]')
      assert.strictEqual(html.querySelector('figcaption')?.textContent, 'plan.html')
      const page = html.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
      // The frame is its own document: the page's theme tokens are injected, or system colours stand in for them, so a
      // card never draws a white page with black text inside a dark transcript.
      for (const token of ['--notre-color-bg', '--notre-color-fg', '--notre-color-border', '--notre-color-accent'])
        assert.include(page, `${token}:`, `the page document declares ${token}`)
      assert.include(page, ':where(body)', "default colours sit under :where() so the page's own CSS wins")
      // Expand is a person's click, and the expanded frame is the same sandboxed, no-network document.
      const open = [...html.querySelectorAll('button')].find(button => button.textContent === 'Open full screen')
      assert.isTrue(open instanceof HTMLButtonElement, 'the card offers Open full screen')
      if (open instanceof HTMLElement) open.click()
      const full = yield* appeared(root, '[data-artifact-fullscreen]')
      assert.strictEqual(full.querySelector('iframe')?.getAttribute('sandbox'), 'allow-scripts')
      const close = [...full.querySelectorAll('button')].find(button => button.textContent === 'Close full screen')
      if (close instanceof HTMLElement) close.click()
      yield* gone(root, '[data-artifact-fullscreen]')
      const diagram = yield* appeared(yield* draw('call-diagram'), 'figure[data-artifact-card="mermaid"]')
      assert.include(diagram.querySelector('iframe')?.getAttribute('srcdoc') ?? '', 'graph TD; A--&gt;B')
      assert.strictEqual(diagram.querySelector('iframe')?.getAttribute('sandbox'), 'allow-scripts')
      yield* appeared(yield* draw('call-notes'), '[data-artifact-card="none"]')
      yield* appeared(yield* draw('call-unknown'), '[data-artifact-card="none"]')
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
