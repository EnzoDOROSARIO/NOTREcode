import { BrowserHost } from '@effect/ui/html'
import type { KernelClient } from '@notrecode/web-plugin/client'
import type { PageThemeHost } from '@notrecode/web-plugin/page-theme'
import { Effect, Layer } from 'effect'
import { Onboarding } from './onboarding.ts'
import { SetupAddress } from './setup-address.ts'

/**
 * `?setup`: the first run as a page of its own (Raycast's and Linear's onboarding), with no rail, dock or composer
 * behind it. It is the first-run card's component in its page layout, on the page's one connection, so it walks the
 * same `onboarding.status` steps as the card, `notre setup` and the TUI's `/setup`. A chunk of its own: a page that never
 * opens setup never loads it.
 */
export const mountSetupPage = (options: { readonly container: HTMLElement; readonly resources: Layer.Layer<KernelClient | PageThemeHost> }) =>
  Effect.scoped(
    Layer.build(options.resources).pipe(
      Effect.flatMap(context =>
        BrowserHost.mountEffect(Onboarding, { report: '', page: true, screen: SetupAddress.screen() }, options.container).pipe(Effect.provide(context)),
      ),
      Effect.andThen(Effect.never),
    ),
  )
