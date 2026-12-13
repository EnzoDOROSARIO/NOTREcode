import { WebAppMount } from '@notrecode/runtime-contracts/services'
import { uiModule } from '@notrecode/runtime-contracts/ui'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { CurrentInvocation, type Invocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { WebAppOptions } from '@notrecode/web-app/settings'
import { Effect, FileSystem, Option, Path, Redacted, Ref } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { Secrets } from './secrets.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const frameInvocation: Invocation = { participant: { id: 'web-frame', kind: 'service' }, scope: {}, correlationId: 'web-frame' }

/**
 * The web UI this installation serves (VISION §5.14): `notre serve` answers `/` with its own build, and the servers this
 * installation signs into. On by default and free until a request reaches `/`: the built-in registers the page into
 * `WebAppMount`, and the server profile reads it per request. How a browser signs in is the `web-auth` built-in's.
 *
 * Its own built-in id, `web-app`, because `web` already belongs to the UI's shared preferences (the theme).
 */
export const webAppBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'web-app',
    description: 'The web UI this installation serves at / and the servers it signs into.',
    enabledByDefault: true,
    config: WebAppOptions,
    machineSettings: ['servers'],
    manifest: {
      tags: ['ui', 'remote'],
      area: 'general',
      name: 'Web app',
      hosts: ['web'],
      requires: { plugins: ['threads'] },
      capabilities: { operations: ['web.servers', 'web.open', 'web.serverInvoke', 'web.serverStart', 'servers.*'], permissions: ['net'] },
    },
    load: async config => {
      const web = await loadPlugin('@notrecode/web-app')
      const assetsSource = await import('@notrecode/web-app/assets-source')
      // The page is not a contribution: it goes to the server profile through the mount, so one generation owns it.
      return [
        definePlugin({
          id: 'web-app',
          version: '0.1.0',
          operations: web.operations,
          setup: Effect.gen(function* () {
            const mount = yield* WebAppMount
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            // `web.open` reads a paired server's `secret:ALIAS` token here, on the machine that keeps it: the plugin never
            // sees the store, only the value one reference names.
            const secrets = yield* Secrets
            const plugin = web.webAppPlugin({
              ...config,
              // The paired servers' tokens stay here: `web.open` sends one to the server that issued it and prints neither.
              resolveSecret: ref => Effect.map(secrets.resolve(ref), Redacted.value),
            })
            const contributed = yield* plugin.setup
            // One read for the whole server: the loader closes over the file system it is built in, and a build it cannot
            // read answers 500 with the rebuild the route names (an absent build stays the 503 page).
            const assets = yield* assetsSource.loadWebAssets.pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.provideService(Path.Path, path))
            // A plugin frame is served from its own route, through the same `ui.module` reader every plugin UI file uses,
            // so the built bundle's embedded folders answer too; only a missing file becomes a 404. The reader takes the
            // kernel the server hands the page factory, the same way every transport call does.
            yield* Ref.set(
              mount.app,
              Option.some((kernel: KernelShape) =>
                web.webAppRoute({
                  assets,
                  readUiFile: (input: { readonly plugin: string; readonly path: string }) =>
                    kernel.invoke(uiModule, input).pipe(
                      Effect.provideService(CurrentInvocation, frameInvocation),
                      Effect.catchTag('UiModuleUnavailable', () => Effect.succeed(null)),
                      Effect.map(file => (file === null ? null : { source: file.source, contentType: file.contentType })),
                    ),
                }),
              ),
            )

            return contributed
          }),
        }),
      ]
    },
  })
