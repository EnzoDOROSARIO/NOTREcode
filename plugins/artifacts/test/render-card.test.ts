import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { type UiContribution, uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { PluginUi } from '@maocode/docklayout/sources'
import { type KernelShape, withInvocation } from '@maocode/kernel'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Option } from 'effect'
import { artifactsPut } from '../src/contracts.ts'
import { alice, artifactsKernel, scratch } from './harness.ts'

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

/**
 * The producer asks for the Effect UI body (`version: 2`, mounted in apps/web/test/artifacts-card.effect.test.ts); the
 * same module still answers the v1 Foldkit body, which is what a rollback of that declaration serves and what this
 * headless test loads.
 */
const asRolledBack = (entries: ReadonlyArray<UiContribution>): ReadonlyArray<UiContribution> =>
  entries.map(entry => {
    assert.deepNestedInclude(entry, { 'source.version': 2 }, `${entry.id} asks for the Effect UI body`)
    return entry.source._tag === 'Module' ? { ...entry, source: { _tag: 'Module', path: entry.source.path } } : entry
  })

describe('page and diagram cards (artifacts.put tool rows)', () => {
  it.live('draws stored HTML and Mermaid in a sandboxed frame and nothing for other artifacts', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      const kernel = yield* artifactsKernel({ scratch: dir, providers: [layoutPlugin()] })
      yield* Effect.gen(function* () {
        const thread = yield* kernel.invoke(threadsCreate, { title: 'explain' })
        yield* shown(kernel, thread.id, 'call-html', {
          text: '<h1>Plan</h1><script>document.body.append("ok")</script>',
          mediaType: 'text/html',
          name: 'plan.html',
        })
        yield* shown(kernel, thread.id, 'call-diagram', { text: 'graph TD; A-->B', mediaType: 'text/vnd.mermaid' })
        yield* shown(kernel, thread.id, 'call-notes', { text: 'just notes', mediaType: 'text/plain' })

        const entries = yield* kernel.invoke(uiContributions, { slot: 'timeline.card:artifacts.put' })
        assert.deepStrictEqual(
          entries.map(entry => entry.id),
          ['artifacts.render-card'],
        )
        const registry = createRegistry()
        PluginUi.registerContributions({
          registry,
          entries: asRolledBack(entries),
          builtins: {},
          invoke: (operation, input) => kernel.invoke(operation, input).pipe(withInvocation(alice)),
        })
        const body = yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'timeline.card:artifacts.put', id: 'artifacts.render-card' })))
        const load = (callId: string) =>
          Effect.gen(function* () {
            const started = Option.getOrThrow(body?.init({ threadId: thread.id, callId }) ?? Option.none())
            const [message] = yield* Effect.forEach(started.commands, command => command.effect)
            return message
          })
        assert.deepNestedInclude(yield* load('call-html'), { 'card.kind': 'html', 'card.title': 'plan.html' })
        assert.deepNestedInclude(yield* load('call-diagram'), { 'card.kind': 'mermaid', 'card.source': 'graph TD; A-->B' })
        assert.deepStrictEqual(yield* load('call-notes'), { _tag: 'Loaded', card: null }, 'plain text is not a card')
        assert.deepStrictEqual(yield* load('call-unknown'), { _tag: 'Loaded', card: null })
      }).pipe(withInvocation(alice))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('cards: false contributes nothing', () =>
    Effect.gen(function* () {
      const dir = yield* scratch
      const kernel = yield* artifactsKernel({ scratch: dir, providers: [layoutPlugin()], artifacts: { cards: false } })
      assert.deepStrictEqual(yield* kernel.invoke(uiContributions, { slot: 'timeline.card:artifacts.put' }), [])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
