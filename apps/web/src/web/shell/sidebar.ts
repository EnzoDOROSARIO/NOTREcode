import type { Html } from '@effect/ui/html'
import { classes, phoneTargets, settingsNote, truncate } from '../design/common.ts'
import { ShellChrome, shellStyles } from './chrome.ts'
import { ThreadListMessage } from './chrome-parts.ts'
import { ShellMessage, type ShellModel } from './shell-model.ts'
import { ShellRead } from './shell-read.ts'

/**
 * The drawer's thread list: the first eight of the same threads the Threads panel lists (`model.threadTitles`), drawn
 * as rows of their own. A second draw of the panel's own view would repeat its ids (`#thread-list`, `#new-thread`), so
 * these rows carry their own, and picking one goes through the list's own message so the shell closes the drawer and
 * opens the thread.
 */
const drawerThreads = <M>(h: Html.H<M>, model: ShellModel, wrap: (message: ShellMessage) => M) => {
  const active = ShellRead.currentThreadId(model)
  const threads = model.threadTitles.slice(0, 8)
  return h.div
    .attr('id', 'drawer-threads')
    .class(shellStyles.drawerThreads)
    .attr('aria-label', 'Threads')
    .children(
      ...(threads.length === 0
        ? [h.p.class(classes(settingsNote, shellStyles.drawerEmpty)).children('No thread yet.')]
        : threads.map(thread =>
            h.button
              .key(thread.threadId)
              .attr('id', `drawer-thread-${thread.threadId}`)
              .class(shellStyles.drawerThread)
              .attr('data-drawer-row', thread.threadId)
              .attr('data-active', String(thread.threadId === active))
              .attr('title', thread.title)
              .on(
                'click',
                wrap(
                  ShellMessage.GotThreadListMessage({ message: ThreadListMessage.Selected({ threadId: thread.threadId, title: thread.title, newTab: false }) }),
                ),
              )
              .children(h.span.class(truncate).children(thread.title)),
          )),
    )
}

/** The phone's app menu: a drawer from the left, since a phone draws no rail. */
export const sidebarView = <M>(h: Html.H<M>, model: ShellModel, wrap: (message: ShellMessage) => M) =>
  h.aside
    .attr('id', 'sidebar')
    .class(classes(shellStyles.sidebar, phoneTargets))
    .attr('aria-label', 'Menu')
    .on('keydown', ({ key }) => (key === 'Escape' && model.sidebarOpen ? wrap(ShellMessage.ClosedSidebar()) : undefined), { preventDefault: true })
    .children(
      h.div.class(shellStyles.sidebarHead).children(
        h.span.class(shellStyles.brand).children('maocode'),
        ShellChrome.button(h, {
          label: 'Close menu',
          icon: 'close',
          variant: 'icon',
          onClick: wrap(ShellMessage.ClosedSidebar()),
          className: shellStyles.drawerOnly,
        }),
      ),
      h.div.class(shellStyles.menuList).children(
        // A phone user looks for threads and a new thread in the menu, not behind the top strip's Threads tab.
        ShellChrome.button(h, {
          label: 'New thread',
          icon: 'plus',
          variant: 'ghost',
          onClick: wrap(ShellMessage.PaletteRan({ action: { _tag: 'NewThread' } })),
          id: 'drawer-new-thread',
          className: shellStyles.settingsButton,
        }).attr('data-drawer-row', 'new-thread'),
        drawerThreads(h, model, wrap),
        ...ShellChrome.appControls(h, model, { compact: false, wrap }),
      ),
    )
