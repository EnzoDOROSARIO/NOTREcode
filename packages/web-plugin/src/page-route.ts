import type { Effect, Layer, Option } from 'effect'
import type { KernelClient } from './client.ts'
import type { PageThemeHost } from './page-theme.ts'

/** The page's address, as a route reads it before anything mounts. */
interface PageAddress {
  readonly search: string
  readonly hash: string
}

/**
 * The shell on a connection to the served page's own origin, which the entry builds and mounts: `token` is the
 * credential, `renewToken` the way a refused one is replaced, `refused` runs when the connection is refused (never on a
 * drop), and `connected` runs beside the shell once its connection is welcomed.
 */
export interface ServedShellOptions {
  readonly token: string
  readonly renewToken?: Effect.Effect<Option.Option<string>>
  readonly refused?: () => void
  readonly connected: Effect.Effect<void, never, KernelClient>
}

/**
 * A page of its own instead of the shell, owned by the plugin that serves it: a `./page/<name>` export whose default is
 * one route, listed in the page's generated `page-routes.gen.ts`. A route module stays small, since the table loads with
 * the entry: it reads the address and imports its page only when it opens.
 *
 * 1. `Detached` opens before any connection (the component gallery, a pairing link). `open` answers whether it took the
 *    page; one that declines leaves it to the next route, then to the shell.
 * 2. `SignIn` is the served page's way in: it holds the credential (a link's code, a kept session, the local one), mounts
 *    the shell with it through `mountShell`, or draws its own sign-in screen in `container`.
 * 3. `Connected` opens once the page has its connection, instead of the shell (the first-run setup page): `resources` is
 *    the page's one connection and the host services a page draws with, which the route builds in a scope of its own
 *    that lasts as long as the page. One that declines leaves the page to the next route, then to the shell.
 */
export type PageRoute =
  | {
      readonly _tag: 'Detached'
      readonly id: string
      readonly open: (input: { readonly container: HTMLElement; readonly address: PageAddress }) => Effect.Effect<boolean>
    }
  | {
      readonly _tag: 'SignIn'
      readonly id: string
      readonly enter: (input: { readonly container: HTMLElement; readonly mountShell: (options: ServedShellOptions) => void }) => Effect.Effect<void>
    }
  | {
      readonly _tag: 'Connected'
      readonly id: string
      readonly open: (input: {
        readonly container: HTMLElement
        readonly address: PageAddress
        readonly resources: Layer.Layer<KernelClient | PageThemeHost>
      }) => Effect.Effect<boolean>
    }

const detached = (route: Omit<Extract<PageRoute, { readonly _tag: 'Detached' }>, '_tag'>): PageRoute => ({
  _tag: 'Detached',
  id: route.id,
  open: route.open,
})

const signIn = (route: Omit<Extract<PageRoute, { readonly _tag: 'SignIn' }>, '_tag'>): PageRoute => ({
  _tag: 'SignIn',
  id: route.id,
  enter: route.enter,
})

const connected = (route: Omit<Extract<PageRoute, { readonly _tag: 'Connected' }>, '_tag'>): PageRoute => ({
  _tag: 'Connected',
  id: route.id,
  open: route.open,
})

export const PageRoutes = { detached, signIn, connected }
