import type { Panel } from '@notrecode/docklayout/tree'

/**
 * The thread header's panel icons (owner 2026-12-07, VS Code's editor title actions): every view a plugin declares with
 * `threadLauncher` (`PanelKind`), as one icon at the header's end, opening that view on the header's thread through
 * `page.panel.open`, so a key, the palette and an agent open it the same way. `open` marks the views already open for
 * this thread, as VS Code marks a toggled view.
 */

interface LauncherKind {
  readonly id: string
  readonly title: string
  readonly icon?: string | undefined
  readonly threadLauncher?: boolean | undefined
}

type OpenPanel = Pick<Panel, 'kind' | 'params'>

export interface ThreadLauncher {
  readonly kind: string
  readonly title: string
  readonly icon: string | undefined
  readonly open: boolean
  readonly command: { readonly id: 'page.panel.open'; readonly input: { readonly kind: string; readonly params: { readonly threadId: string } } }
}

export const threadLaunchers = (input: {
  readonly kinds: ReadonlyArray<LauncherKind>
  readonly panels: { readonly [panel: string]: OpenPanel | undefined }
  readonly threadId: string
}): ReadonlyArray<ThreadLauncher> => {
  if (input.threadId === '') return []
  const open = Object.values(input.panels)
  return input.kinds
    .filter(kind => kind.threadLauncher === true)
    .toSorted((left, right) => left.title.localeCompare(right.title))
    .map(kind => ({
      kind: kind.id,
      title: kind.title,
      icon: kind.icon,
      open: open.some(panel => panel?.kind === kind.id && panel.params.threadId === input.threadId),
      command: { id: 'page.panel.open', input: { kind: kind.id, params: { threadId: input.threadId } } },
    }))
}
