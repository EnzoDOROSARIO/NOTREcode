/**
 * The thread header's panel icons (owner 2026-12-07, VS Code's editor title actions): every view a plugin declares with
 * `threadLauncher` (`PanelKind`), as one icon at the header's end, opening that view on the header's thread through
 * `page.panel.open`, so a key, the palette and an agent open it the same way. `open` marks the views already open for
 * this thread (a rail tab that follows the focused thread counts for that thread), as VS Code marks a toggled view. The
 * thread panel moves into `plugins/threads` (`4f-panel`), so the list lives here, where both the shell and the panel read
 * it without a plugin package reaching `@notrecode/docklayout`.
 */
import type { Schema } from 'effect'

interface LauncherKind {
  readonly id: string
  readonly title: string
  readonly icon?: string | undefined
  readonly params?: ReadonlyArray<string> | undefined
  readonly threadLauncher?: boolean | undefined
}

/** One open panel, as the list reads it: the layout's `Panel` narrowed to what the list tells apart. */
interface OpenPanel {
  readonly kind: string
  readonly params: Readonly<Record<string, Schema.Json>>
}

/** Views that follow the focused thread (the VCS graph's rail tab): which kinds do, and which of their panels does. */
export class FollowsFocus {
  /**
   * A thread view whose panel without a `threadId` follows the focused thread: it declares `threadLauncher` but no
   * `threadId` param, so an open leaves the param out instead of pinning it. A view that declares the param (Review,
   * Files) reads nothing without it.
   */
  static readonly kind = (kind: Pick<LauncherKind, 'params' | 'threadLauncher'>): boolean =>
    kind.threadLauncher === true && kind.params?.includes('threadId') !== true

  /** A panel of such a kind that names no thread of its own: it shows whichever thread is focused. */
  static readonly panel = (panel: Pick<OpenPanel, 'params'>): boolean => {
    const threadId = panel.params['threadId']
    return typeof threadId !== 'string' || threadId === ''
  }
}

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
  /** The focused thread: a view's panel that follows focus is open for it. */
  readonly focusedThreadId: string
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
      open: open.some(
        panel =>
          panel?.kind === kind.id &&
          (panel.params.threadId === input.threadId || (input.threadId === input.focusedThreadId && FollowsFocus.kind(kind) && FollowsFocus.panel(panel))),
      ),
      command: { id: 'page.panel.open', input: { kind: kind.id, params: { threadId: input.threadId } } },
    }))
}
