import { createRegistry } from '@maocode/docklayout/ui/body'
import { pagePanels } from '@maocode/web-plugin/page-panels'
import { Struct } from 'effect'
import { ShellLayout, shellKinds, type ShellRegistry } from './shell-layout.ts'

/**
 * The page's one registry of panel kinds and slot items: the shell's own kinds, the islands that open as panels, and
 * what plugins contribute once connected. The entry mounts the root on it; the shell actions and the WebMCP glue read
 * the kinds it holds when they list them.
 */
export const pageRegistry: ShellRegistry = createRegistry()
ShellLayout.registerKinds(pageRegistry)

// What a plugin's view may offer to open (the new tab's launcher): every kind but the new-tab one, a thread tab as New
// thread. A kind whose params name a thread shows one thread, so it waits for a focused thread. The shell's descriptions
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
              threadView: (kind.params ?? []).includes('threadId'),
            },
          ],
    ),
  ),
)
