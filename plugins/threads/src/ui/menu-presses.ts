/** The `+` beside a composer, heard by that composer's own list whatever the list is called at the moment. */
import { Effect, Queue, Stream } from 'effect'
import { composerMenuOpens } from '@notrecode/web-plugin/composer-requests'

/**
 * The id the list beside `host` answers to, now and after each change: the focused pane's composer is plain `mentions`,
 * any other carries its panel, so a pane that gains or loses the focus renames its list while it stays mounted.
 */
const menuIds = (host: HTMLElement): Stream.Stream<string> =>
  Stream.callback<string>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const say = () => Queue.offerUnsafe(queue, host.dataset.menuId ?? 'mentions')
        const renamed = new MutationObserver(say)
        renamed.observe(host, { attributes: true, attributeFilter: ['data-menu-id'] })
        say()
        return renamed
      }),
      renamed => Effect.sync(() => renamed.disconnect()),
    ),
  ).pipe(Stream.changes)

/** Each `+` press for the list beside `host`, under whichever id it has at that moment. `named` hears every id first. */
export const menuPresses = (host: HTMLElement, named: (menuId: string) => void = () => undefined): Stream.Stream<string> =>
  menuIds(host).pipe(
    Stream.tap(menuId => Effect.sync(() => named(menuId))),
    Stream.switchMap(menuId => composerMenuOpens(menuId).pipe(Stream.map(() => menuId))),
  )
