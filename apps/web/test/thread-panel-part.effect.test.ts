// @vitest-environment happy-dom
import { Command, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer, Schema } from 'effect'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { KernelClient } from '../src/web/kernel-client.ts'
import { showThread, ThreadPanelMessage, ThreadPanelModel, ThreadPanelPart } from '../src/web/shell/thread/thread-panel-part.ts'
import { threadHeaderChannels } from '../src/web/views/thread-header-facts.ts'
import { appeared } from './fixtures/appeared.ts'

/**
 * The thread panel part drawn inside a tiny Effect UI host, as the shell root will draw it (`plans/work/effect-ui-phase4.md`
 * §6): the header's ids, the timeline and the composer mounted as child components, and another thread shown through
 * the host's own message. The connection is a scene kernel that answers nothing, so every read fails into a message.
 */

const panel = 'p-render'

const HostMessage = UiSchema.TaggedEnum({
  Panel: { message: ThreadPanelMessage },
  Showed: { threadId: Schema.String, title: Schema.String },
})

const toHost = <C extends Command.Command<ThreadPanelMessage, unknown>>(command: C) => Command.map(command, message => HostMessage.Panel({ message }))

const Host = Html.component({ name: 'ThreadPanelHost', model: ThreadPanelModel, message: HostMessage }).make({
  init: $ => {
    const step = ThreadPanelPart.init()
    return $.set(showThread(step.model, { threadId: 't1', title: 'Fix login', choice: undefined, runId: '' })).run(...step.commands.map(toHost))
  },
  update: ($, message) => {
    if (message._tag === 'Showed') return $.set(showThread($.model, { threadId: message.threadId, title: message.title, choice: undefined, runId: '' }))
    const step = ThreadPanelPart.update($.model, message.message)
    return $.set(step.model).run(...step.commands.map(toHost))
  },
  subscriptions: $ => ThreadPanelPart.subscriptions($.model, message => HostMessage.Panel({ message }), `${panel}/`),
  view: (h, model) =>
    ThreadPanelPart.view(h, model, {
      lead: () =>
        h.button
          .attr('id', 'show-other')
          .on('click', HostMessage.Showed({ threadId: 't2', title: 'Other' }))
          .children('Other'),
      chip: () => h.span.attr('id', 'model-chip').children('scripted'),
      budget: () => null,
      headerSlot: () => null,
      commands: () => h.span.attr('id', 'commands-chip'),
      onboarding: () => null,
      landing: () => null,
      shareDraft: false,
      showStarters: false,
      accessories: () => null,
      // The panel's three regions (`thread-regions.ts`), drawn as the shell draws them: each core item in its own wrapper.
      region: (name, core) =>
        h.div.attr('data-ui-region', name).children(Object.entries(core).map(([id, draw]) => h.div.key(id).attr('data-ui-item', id).children(draw()))),
      panel,
      wrap: message => HostMessage.Panel({ message }),
    }),
})

describe('the thread panel part drawn by an Effect UI host', () => {
  it.effect('draws the header ids, mounts the timeline and composer, and resets the header facts for another thread', () =>
    Effect.gen(function* () {
      const scene = yield* SceneKernel.make({ scene: 'thread-panel-part', fixtures: [] })
      const kernel = Layer.succeed(KernelClient, KernelClient.of(scene.client))
      const element = document.createElement('div')
      document.body.append(element)
      yield* BrowserHost.mountEffect(Host, {}, element, { head: false }).pipe(Effect.provide(Layer.provideMerge(ThreadPanelPart.layer, kernel)))

      assert.strictEqual((yield* appeared(element, '#thread-title')).textContent, 'Fix login')
      assert.strictEqual((yield* appeared(element, '#run-state')).getAttribute('data-state'), '')
      assert.strictEqual((yield* appeared(element, '#run-state')).getAttribute('aria-live'), 'polite')
      yield* appeared(element, '#wake-button')
      yield* appeared(element, '[data-thread-panel="t1"][data-thread-empty="false"]')
      yield* appeared(element, '[data-timeline-island] #messages[role="log"]')
      yield* appeared(element, '[data-composer-island] [data-part="composer"]')
      for (const host of ['[data-goal-chip-island]', '[data-branches-island]', '[data-context-island="header"]', '[data-context-island="composer"]']) {
        yield* appeared(element, host)
      }
      assert.strictEqual(threadHeaderChannels.of(panel).current().threadId, 't1')

      const other = element.querySelector('#show-other')
      assert.instanceOf(other, HTMLElement)
      other.click()
      assert.strictEqual((yield* appeared(element, '#thread-title', 'Other')).textContent, 'Other')
      yield* appeared(element, '[data-thread-panel="t2"]')
      assert.strictEqual(threadHeaderChannels.of(panel).current().threadId, 't2', 'the goal chip and the context meter read another thread')
      element.remove()
    }).pipe(Effect.scoped),
  )
})
