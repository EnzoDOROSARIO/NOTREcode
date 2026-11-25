import { contribute, whenLoaded } from '@maocode/kernel'
import { Context, Effect, FileSystem, Layer, Path } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { uiModule, UiModuleUnavailable } from './contracts.ts'

const uiPath = /^ui\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(js|mjs|css|html)$/
const contentTypes = { js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', html: 'text/html' } as const

const unavailable = (plugin: string, path: string, reason: string) =>
  new UiModuleUnavailable({
    message: `the UI file ${path} of plugin ${plugin} cannot be served: ${reason}`,
    hint: "Ship the file under the plugin's ui/ folder (a .js, .mjs, .css or .html path relative to the plugin), and check that the plugin is installed.",
  })

/**
 * Reads `ui/**` files of a plugin folder: only `.js`, `.mjs`, `.css`, `.html` under `<root>/ui/`, symlinks resolved and
 * refused when they leave it. The services are captured once, so the reader runs inside any contribution.
 */
export const makeUiReader = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = Context.get(yield* Layer.build(Digest.layerWebCrypto), Digest.Digest)
  return Effect.fn('ui module read')(function* (root: string | undefined, input: { readonly plugin: string; readonly path: string }) {
    const match = uiPath.exec(input.path)
    if (root === undefined) return yield* unavailable(input.plugin, input.path, 'the plugin ships no UI folder')
    if (match === null || input.path.split('/').some(segment => segment === '..'))
      return yield* unavailable(input.plugin, input.path, 'only files under ui/ ending in .js, .mjs, .css or .html are served')
    const realRoot = yield* fs
      .realPath(path.join(root, 'ui'))
      .pipe(Effect.mapError(() => unavailable(input.plugin, input.path, 'the plugin has no ui/ folder')))
    const file = yield* fs.realPath(path.join(root, input.path)).pipe(Effect.mapError(() => unavailable(input.plugin, input.path, 'no such file')))
    if (!file.startsWith(realRoot + path.sep)) return yield* unavailable(input.plugin, input.path, 'the path leaves the ui/ folder')
    const bytes = yield* fs.readFile(file).pipe(Effect.mapError(error => unavailable(input.plugin, input.path, error.message)))
    const contentType = contentTypes[match[1] === 'mjs' || match[1] === 'css' || match[1] === 'html' ? match[1] : 'js']
    return { source: new TextDecoder().decode(bytes), sha256: yield* digest.digestHex(Digest.sha256, bytes), contentType }
  })
})

/**
 * Serves a plugin's own `ui/` folder through `ui.module`, from the plugin's setup:
 * `yield* serveUiFolder({ plugin: 'hello-panel', root: path.dirname(…) })`. An `around` contribution that answers for
 * this plugin and passes every other request on, so no host config lists the folder. Skipped (guarded by
 * `whenLoaded`) when the docklayout plugin is off.
 */
export const serveUiFolder = (options: { readonly plugin: string; readonly root: string }) =>
  Effect.map(makeUiReader, read =>
    whenLoaded(
      contribute(uiModule).around({
        name: `ui-folder-${options.plugin}`,
        wrap: next => input => (input.plugin === options.plugin ? read(options.root, input) : next(input)),
      }),
    ),
  )
