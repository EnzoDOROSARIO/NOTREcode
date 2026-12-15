import { PageRoutes } from '@notrecode/web-plugin/page-route'
import { Effect, Option } from 'effect'

/**
 * `#<pairing link>`: the page a phone opens from `notre pair`. The link and the relay client load only when the page has
 * a fragment; a fragment that is no pairing link (a login link's `#login=`) leaves the page to the next route.
 */
export default PageRoutes.detached({
  id: 'pair',
  open: input =>
    input.address.hash.length > 1
      ? Effect.promise(() => import('./pairing.ts')).pipe(
          Effect.flatMap(({ Pairing }) =>
            Option.match(Pairing.linkOf(input.address.hash), {
              onNone: () => Effect.succeed(false),
              onSome: link =>
                Effect.promise(() => import('./pair-page.ts')).pipe(
                  Effect.map(page => page.mountPairing(link, input.container)),
                  Effect.as(true),
                ),
            }),
          ),
        )
      : Effect.succeed(false),
})
