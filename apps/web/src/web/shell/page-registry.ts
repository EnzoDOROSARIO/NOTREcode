import { resolveSlot } from '@maocode/docklayout/order'
import { createRegistry, slotItemKey } from '@maocode/docklayout/ui/body'
import { slotWhenHolds } from '@maocode/runtime-contracts/slot-when'
import { pageMenuItems } from '@maocode/web-plugin/menu-items'
import { pagePanels } from '@maocode/web-plugin/page-panels'
import { pageCodeBlockActions } from '@maocode/web-plugin/code-block-actions'
import { pagePathOpeners } from '@maocode/web-plugin/path-openers'
import { pageSlots, pageTurns } from '@maocode/web-plugin/page-sources'
import { Effect, Stream, Struct } from 'effect'
import { ShellLayout, shellKinds, type ShellRegistry } from './shell-layout.ts'

/**
 * The page's one registry of panel kinds and slot items: the shell's own kinds, the islands that open as panels, and
 * what plugins contribute once connected. The entry mounts the root on it; the shell actions and the WebMCP glue read
 * the kinds it holds when they list them.
 */
export const pageRegistry: ShellRegistry = createRegistry()
ShellLayout.registerKinds(pageRegistry)

// What a plugin's view may offer to open (the new tab's launcher): every kind but the new-tab one, a thread tab as New
// thread. A kind whose params name a thread shows one thread, and one that needs a param opens only bound to it. The shell's descriptions
// load with the list, never with the first paint.
pagePanels.provide(() =>
  import('./view-descriptions.ts').then(({ viewDescriptions }) =>
    pageRegistry.kinds().flatMap(kind =>
      kind.newTab === true
        ? []
        : [
            {
              kind: kind.id,
              title: kind.id === shellKinds.thread ? 'New thread' : kind.title,
              ...Struct.pick(kind, ['icon', 'plugin', 'badge']),
              description: kind.description ?? viewDescriptions.get(kind.id),
              bound: (kind.params ?? []).includes('threadId') || (kind.needs ?? []).length > 0,
            },
          ],
    ),
  ),
)

// What a plugin's view draws inside itself (a list row's badges): the items this registry holds, in their declared order.
pageSlots.provide({
  ordered: (slot, params) => resolveSlot(pageRegistry.slotItems(slot)).ordered.filter(item => slotWhenHolds({ when: item.when, params })),
  load: (slot, id) => pageRegistry.load(slotItemKey({ slot, id })),
  version: pageRegistry.version,
  subscribe: pageRegistry.subscribe,
})

// The entries plugins add to a context menu, which a plugin's own menu (a thread row's) lists after its entries.
pageMenuItems.provide(pageRegistry.menuItems)

// What opens a workspace file an answer links to: the plugins' openers, highest priority first.
pagePathOpeners.provide(pageRegistry.pathOpeners)

// The buttons plugins put in a fenced code block's bar, by the block's language.
pageCodeBlockActions.provide(pageRegistry.codeBlockActions)

// The turns a plugin's thread list follows, read from `agent.events` only once a view subscribes.
pageTurns.provide(() => Stream.unwrap(Effect.promise(() => import('./turn-steps.ts')).pipe(Effect.map(module => module.turnSteps))))
