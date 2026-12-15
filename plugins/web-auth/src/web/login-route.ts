import { PageRoutes } from '@notrecode/web-plugin/page-route'
import { Effect } from 'effect'
import { LoginLink } from './link-fragment.ts'

/**
 * The served page's way in: the sign-in screen, or the shell on a link's, a kept or the local session. The login link's
 * code leaves the address before anything awaits; the session client and the screen load after it.
 */
export default PageRoutes.signIn({
  id: 'login',
  enter: input =>
    Effect.sync(() => LoginLink.take(LoginLink.current())).pipe(
      Effect.flatMap(fragmentCode =>
        Effect.promise(() =>
          import('./served-boot.ts').then(boot => boot.enterServed({ container: input.container, fragmentCode, mountShell: input.mountShell })),
        ),
      ),
    ),
})
