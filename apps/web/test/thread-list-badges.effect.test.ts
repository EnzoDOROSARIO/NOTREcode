// @vitest-environment happy-dom
import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import type { Thread } from '@maocode/threads/contracts'
import { IslandEvents, IslandParams } from '@maocode/web-plugin'
import { Effect, Layer, Schema } from 'effect'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { mountIsland } from '../src/web/effect-ui/island.ts'
import { KernelClient } from '../src/web/kernel-client.ts'
import { pageRegistry } from '../src/web/shell/page-registry.ts'
import { ThreadList, ThreadListEvents } from '../src/web/views/thread-list-component.ts'
import { appeared } from './fixtures/appeared.ts'

/**
 * The thread list knows no plugin's badge (audit finding 9): each row draws the `thread.row.badges` slot, and an item
 * there gets the row's thread, whether a panel shows it and whether the person picked it in the list. The inbox's unread
 * pill is one such item (`plugins/inbox/test/row-badge.effect.test.ts`); here a fixture plugin's item stands in for it.
 */

const thread = (id: string, title: string): Thread => ({
  id,
  title,
  project: null,
  createdBy: { id: 'local', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt: 2,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

describe('a thread row draws the badges plugins put in thread.row.badges', () => {
  it.effect('each row mounts the item with its own thread, and a late registration redraws the rows', () =>
    Effect.gen(function* () {
      const scene = yield* SceneKernel.make({
        scene: 'thread-list-badges',
        fixtures: [{ operation: 'threads.list', reply: { ok: true, output: { threads: [thread('t1', 'First'), thread('t2', 'Second')], next: null } } }],
      })
      const element = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('div'))),
        created => Effect.sync(() => created.remove()),
      )
      yield* mountIsland({
        component: ThreadList,
        events: ThreadListEvents,
        props: {},
        element,
        layer: Layer.succeed(KernelClient, KernelClient.of(scene.client)),
        onEvent: () => undefined,
      })
      yield* appeared(element, '#threads li[data-thread="t2"]')
      assert.isNull(element.querySelector('[data-slot-item]'), 'no plugin badged a row yet')

      // The plugin's item registers after the first frame, as plugin UI does once the page is connected.
      const unregister = pageRegistry.registerSlotItem({ slot: 'thread.row.badges', id: 'fixture.badge', body: () => Promise.resolve(badge) })
      yield* Effect.addFinalizer(() => Effect.sync(unregister))
      for (const threadId of ['t1', 't2']) {
        const drawn = yield* appeared(element, `#threads li[data-thread="${threadId}"] [data-slot-item="fixture.badge"] [data-badge]`)
        assert.deepStrictEqual(JSON.parse(drawn.getAttribute('data-badge') ?? '{}'), { threadId, inPanel: 'false', selected: 'false' })
      }
    }).pipe(Effect.scoped),
  )
})

/** The fixture plugin's badge: it shows the params its row handed it, as data a test reads. */
const BadgeMessage = UiSchema.TaggedEnum({ Read: { threadId: Schema.String, inPanel: Schema.String, selected: Schema.String } })

class ReadParams extends Command.Service<ReadParams>()('fixture-badge/ReadParams', { args: {}, success: BadgeMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const params = yield* IslandParams
      return () => Effect.succeed(BadgeMessage.Read({ threadId: params.threadId ?? '', inPanel: params.inPanel ?? '', selected: params.selected ?? '' }))
    }),
  )
}

const Seen = Schema.NullOr(Schema.Struct({ threadId: Schema.String, inPanel: Schema.String, selected: Schema.String }))

const badge = {
  component: Html.component({ name: 'FixtureBadge', model: Seen, message: BadgeMessage, events: IslandEvents })
    .make({
      init: $ => $.set(null).run(ReadParams.make()),
      update: { Read: ($, params) => $.set({ threadId: params.threadId, inPanel: params.inPanel, selected: params.selected }) },
      view: (h, model) => (model === null ? h.span : h.span.attr('data-badge', JSON.stringify(model))),
    })
    .pipe(Component.provide([ReadParams.layer], { local: true })),
  events: IslandEvents,
}
