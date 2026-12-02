import { uiModule } from '@maocode/runtime-contracts/ui'
import type { KernelShape } from '@maocode/kernel'
import { CurrentInvocation, definePlugin, type Invocation } from '@maocode/kernel'
import { WebAppOptions } from '@maocode/web-app/settings'
import { Effect, FileSystem, Option, Path, Redacted, Ref } from 'effect'
import { SqlClient } from 'effect/sql'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { maoCommandFor, RuntimeConfig } from './config.ts'
import { exposureOf, guestExposure } from './exposure.ts'
import { ownerAuthorityOf } from './owner-token.ts'
import { Secrets } from './secrets.ts'
import { WebAppMount } from './web-mount.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const frameInvocation: Invocation = { participant: { id: 'web-frame', kind: 'service' }, scope: {}, correlationId: 'web-frame' }

/**
 * The web UI this installation serves (VISION §5.14): `mao serve` answers `/` with its own build, and a browser signs in
 * with a single-use link instead of holding a `server.tokens` value. On by default and free until a request reaches `/`:
 * the built-in registers the page and a session resolver into `WebAppMount`, and the server profile reads both per
 * request. The route never widens `server.expose` (the page needs `@ui` named there), and a browser session acts as the
 * participant who minted its link, so it can never call more than the server serves.
 *
 * Its own built-in id, `web-app`, because `web` already belongs to the UI's shared preferences (the theme).
 */
export const webAppBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'web-app',
    description: 'The web UI this installation serves: `mao serve` answers / with its own build, and single-use login links sign a browser in.',
    enabledByDefault: true,
    config: WebAppOptions,
    manifest: { name: 'Web app', requires: { plugins: ['threads'] }, capabilities: { operations: ['web.*'], permissions: ['net'] } },
    load: async config => {
      const web = await loadPlugin('@maocode/web-app')
      const assetsSource = await import('@maocode/web-app/assets-source')
      // The page and the resolver are not contributions: they go to the server profile through the mount, so one
      // generation owns the page, the sessions and the operations that mint them.
      return [
        definePlugin({
          id: 'web-app',
          version: '0.1.0',
          operations: web.operations,
          setup: Effect.gen(function* () {
            const mount = yield* WebAppMount
            const runtimeConfig = yield* RuntimeConfig
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const sql = yield* SqlClient.SqlClient
            // `web.open` reads a paired server's `secret:ALIAS` token here, on the machine that keeps it: the plugin never
            // sees the store, only the value one reference names.
            const secrets = yield* Secrets
            // The owner credential `mao serve` minted reaches `@ui` without `server.expose` naming it, so its links carry no warning.
            const owner = ownerAuthorityOf(runtimeConfig)
            const plugin = web.webAppPlugin({
              ...config,
              // Read per call: the server binds (and re-binds) after every plugin setup, and `server.expose` decides the warning.
              address: Ref.get(mount.address),
              server: Effect.succeed({ host: runtimeConfig.server.host, port: runtimeConfig.server.port }),
              // The raw list: the plugin looks for the `@ui` marker itself (expanding it would hide the name behind its operations).
              exposure: Effect.succeed(runtimeConfig.server.expose),
              owner: owner === undefined ? undefined : { participantId: owner.participantId },
              // The inbox the sign-in request notifies: the installation's configured participant, which is the owner a
              // loopback bind mints for itself.
              ownerParticipant: runtimeConfig.participant,
              // What the waiting page prints for the owner to run: never a secret, and MAOCODE_HOME only for a non-default home.
              maoCommand: yield* maoCommandFor({ home: runtimeConfig.home }),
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
                  kernel,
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
            // An invitation's browser session carries the `@guest` ceiling name; a resolver without this answer refuses it.
            yield* Ref.set(
              mount.credentials,
              Option.some(
                yield* web.WebSessions.fromSql({
                  sql,
                  idleHours: config.sessionIdleHours,
                  ceilingOf: name => (name === guestExposure ? new Set(exposureOf([guestExposure])) : undefined),
                }),
              ),
            )
            return contributed
          }),
        }),
      ]
    },
  })
