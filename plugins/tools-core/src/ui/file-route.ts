import { PageRoutes } from '@notrecode/web-plugin/page-route'
import { Effect } from 'effect'

/**
 * `/?file=<path>&thread=<id>`: one file as a page of its own, in a browser tab (an HTML report an answer names). The
 * page loads only when the address asks for it; `pagePathOpener` in `ui-metadata.ts` writes the address.
 */
export default PageRoutes.connected({
  id: 'file',
  open: input => {
    const search = new URLSearchParams(input.address.search)
    const path = search.get('file') ?? ''
    if (path === '') return Effect.succeed(false)
    return Effect.promise(() => import('./file-page.ts')).pipe(
      Effect.flatMap(page =>
        Effect.forkDetach(page.mountFilePage({ path, thread: search.get('thread') ?? '', container: input.container, resources: input.resources })),
      ),
      Effect.as(true),
    )
  },
})
