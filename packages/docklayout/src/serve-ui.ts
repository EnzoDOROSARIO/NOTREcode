import { contribute } from '@notrecode/kernel/contribution'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { Context, Effect, FileSystem, Layer, Option, Path } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { uiModule, UiModuleUnavailable } from '@notrecode/runtime-contracts/ui'
import { embeddedUi } from './embedded-ui.ts'

const uiPath = /^ui\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(js|mjs|css|html)$/
const contentTypes = { js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', html: 'text/html' } as const

const unavailable = (plugin: string, path: string, reason: string) =>
  new UiModuleUnavailable({
    message: `the UI file ${path} of plugin ${plugin} cannot be served: ${reason}`,
    hint: "Ship the file under the plugin's ui/ folder (a .js, .mjs, .css or .html path relative to the plugin), and check that the plugin is installed.",
  })

const contentTypeOf = (extension: string): (typeof contentTypes)[keyof typeof contentTypes] =>
  contentTypes[extension === 'mjs' || extension === 'css' || extension === 'html' ? extension : 'js']

/**
 * The file a built binary carries: `{ "<plugin>/<path under ui/>": "<source>" }`, written into the bundle by
 * `apps/cli/build.ts` from every built-in plugin's `ui/` folder. `undefined` in a source checkout, which reads the disk.
 */
const embeddedSource = (plugin: string, path: string): string | undefined => embeddedUi?.[`${plugin}/${path.slice('ui/'.length)}`]

/**
 * Reads `ui/**` files of a plugin folder: only `.js`, `.mjs`, `.css`, `.html` under `<root>/ui/`, symlinks resolved and
 * refused when they leave it. The embedded map answers first, so a compiled `notre` serves the plugin UI files it carries
 * instead of failing on a plugin root that points inside its own bundle. The services are captured once, so the reader
 * runs inside any contribution.
 */
export const makeUiReader = Effect.gen(function* () {
  // Optional: a host without a filesystem (a Worker, a Durable Object) still serves the embedded modules.
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem)
  const path = yield* Effect.serviceOption(Path.Path)
  const digest = Context.get(yield* Layer.build(Digest.layerWebCrypto), Digest.Digest)

  return Effect.fn('ui module read')(function* (root: string | undefined, input: { readonly plugin: string; readonly path: string }) {
    const match = uiPath.exec(input.path)
    if (match === null || input.path.split('/').some(segment => segment === '..'))
      return yield* unavailable(input.plugin, input.path, 'only files under ui/ ending in .js, .mjs, .css or .html are served')
    const embedded = embeddedSource(input.plugin, input.path)
    if (embedded !== undefined) {
      const bytes = new TextEncoder().encode(embedded)
      return { source: embedded, sha256: yield* digest.digestHex(Digest.sha256, bytes), contentType: contentTypeOf(match[1] ?? 'js') }
    }
    if (root === undefined) return yield* unavailable(input.plugin, input.path, 'the plugin ships no UI folder')
    if (Option.isNone(fs) || Option.isNone(path))
      return yield* unavailable(input.plugin, input.path, "this host has no filesystem, so only the plugin's embedded UI is served")
    const realRoot = yield* fs.value
      .realPath(path.value.join(root, 'ui'))
      .pipe(Effect.mapError(() => unavailable(input.plugin, input.path, 'the plugin has no ui/ folder')))
    const file = yield* fs.value.realPath(path.value.join(root, input.path)).pipe(Effect.mapError(() => unavailable(input.plugin, input.path, 'no such file')))
    if (!file.startsWith(realRoot + path.value.sep)) return yield* unavailable(input.plugin, input.path, 'the path leaves the ui/ folder')
    const bytes = yield* fs.value.readFile(file).pipe(Effect.mapError(error => unavailable(input.plugin, input.path, error.message)))

    return { source: new TextDecoder().decode(bytes), sha256: yield* digest.digestHex(Digest.sha256, bytes), contentType: contentTypeOf(match[1] ?? 'js') }
  })
})

/**
 * Serves a plugin's own `ui/` folder through `ui.module`, from the plugin's setup:
 * `yield* serveUiFolder({ plugin: 'hello-panel', root: path.dirname(…) })`. An `around` contribution that answers for
 * this plugin and passes every other request on, so no host config lists the folder. `root` may be `undefined` in a
 * compiled binary: the embedded map still answers. Skipped (guarded by `whenLoaded`) when the docklayout plugin is off.
 */
export const serveUiFolder = (options: { readonly plugin: string; readonly root: string | undefined }) =>
  Effect.map(makeUiReader, read =>
    whenLoaded(
      contribute(uiModule).around({
        name: `ui-folder-${options.plugin}`,
        wrap: next => input => (input.plugin === options.plugin ? read(options.root, input) : next(input)),
      }),
    ),
  )
