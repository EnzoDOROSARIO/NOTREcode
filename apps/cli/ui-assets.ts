import { Effect, FileSystem, Path, PlatformError, Schema } from 'effect'
import type { Plugin } from 'rolldown'

/**
 * Every built-in plugin's `ui/` folder, embedded in the `notre` bundle the way `apps/web/dist` is: a plugin's UI files live
 * next to its sources, and a compiled binary has no folder to read (its plugin root resolves inside `$bunfs`), so every
 * panel said "This view could not load". `apps/cli/build.ts` inlines this map as `packages/runtime-contracts/src/ui-host-embedded.ts`,
 * which `serve-ui.ts` reads before the disk.
 *
 * The key is the served plugin id (`ui.module`'s `plugin`): a package's own name for every plugin but the one whose UI
 * files live in another package (`web-push` in the inbox package).
 */

export interface UiAssets {
  /** `{ "server-clients/clients-chip.js": "<source>" }`, sorted so two builds of one tree write the same map. */
  readonly files: Readonly<Record<string, string>>
  readonly count: number
  /** The sources' size, for the build log. */
  readonly bytes: number
}

class UiAssetsFailure extends Schema.TaggedError<UiAssetsFailure>()('UiAssetsFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** Plugin ids whose `ui/` folder is not their own package's. */
const borrowedUi = [{ plugin: 'web-push', package: '@notrecode/inbox', directory: 'plugins/inbox' }] as const

const PackageJson = Schema.Struct({ name: Schema.optionalKey(Schema.String) })

const failure = (message: string): UiAssetsFailure =>
  new UiAssetsFailure({ message, hint: 'Fix the plugin package that ships the ui/ folder, then rebuild with node apps/cli/build.ts.' })

const readFailure = (plugin: string) => (error: PlatformError.PlatformError) => failure(`cannot read ${plugin}'s ui/ folder: ${error.message}`)

const existsFailure = (target: string) => (error: PlatformError.PlatformError) => failure(`cannot check ${target}: ${error.message}`)

/** Every regular file under one `ui/` folder, keyed `<plugin>/<path under ui/>`. */
const readUiFolder = (input: {
  readonly plugin: string
  readonly directory: string
}): Effect.Effect<ReadonlyArray<readonly [string, string]>, UiAssetsFailure, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files: Array<readonly [string, string]> = []
    const walk = (relative: string): Effect.Effect<void, UiAssetsFailure, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function* () {
        for (const entry of (yield* fs.readDirectory(path.join(input.directory, relative)).pipe(Effect.mapError(readFailure(input.plugin)))).sort()) {
          const child = relative === '' ? entry : `${relative}/${entry}`
          const absolute = path.join(input.directory, child)
          const info = yield* fs.stat(absolute).pipe(Effect.mapError(readFailure(input.plugin)))
          if (info.type === 'Directory') yield* walk(child)
          else
            files.push([
              `${input.plugin}/${child.replaceAll('\\', '/')}`,
              new TextDecoder().decode(yield* fs.readFile(absolute).pipe(Effect.mapError(readFailure(input.plugin)))),
            ])
        }
      })
    yield* walk('')

    return files
  })

/**
 * Every built-in `ui/` folder: `plugins/*` that has one, by package name, plus the borrowed id above. `keep` names the
 * plugin packages a slim build ships: a view of any other package has no plugin to serve it, so it stays out.
 */
export const readUiFolders = (options: {
  readonly root: string
  readonly keep?: ReadonlySet<string> | undefined
}): Effect.Effect<UiAssets, UiAssetsFailure, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const plugins = yield* fs
      .readDirectory(path.join(options.root, 'plugins'))
      .pipe(Effect.mapError(error => failure(`cannot list plugins/: ${error.message}`)))
    const shipped = (name: string): boolean => options.keep === undefined || options.keep.has(name)
    const folders: Array<{ readonly plugin: string; readonly directory: string }> = []
    for (const entry of plugins.sort()) {
      const directory = path.join(options.root, 'plugins', entry)
      if (!(yield* fs.exists(path.join(directory, 'ui')).pipe(Effect.mapError(existsFailure(`plugins/${entry}/ui`))))) continue
      const manifest = yield* fs
        .readFileString(path.join(directory, 'package.json'))
        .pipe(Effect.mapError(error => failure(`cannot read ${entry}'s package.json: ${error.message}`)))
      const manifestValue = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PackageJson))(manifest).pipe(
        Effect.mapError(() => failure(`${entry} has no package name`)),
      )
      const name = manifestValue.name ?? entry
      if (!shipped(name)) continue
      folders.push({ plugin: name.startsWith('@notrecode/') ? name.slice('@notrecode/'.length) : entry, directory })
    }
    for (const borrowed of borrowedUi)
      if (shipped(borrowed.package)) folders.push({ plugin: borrowed.plugin, directory: path.join(options.root, borrowed.directory) })

    const map = new Map<string, string>()
    let bytes = 0
    for (const folder of folders) {
      if (!(yield* fs.exists(path.join(folder.directory, 'ui')).pipe(Effect.mapError(existsFailure(`${folder.plugin}'s ui/ folder`))))) continue
      for (const [key, source] of yield* readUiFolder({ plugin: folder.plugin, directory: path.join(folder.directory, 'ui') })) {
        map.set(key, source)
        bytes += new TextEncoder().encode(source).byteLength
      }
    }

    const files = Object.fromEntries([...map].sort(([left], [right]) => (left < right ? -1 : 1)))
    return { files, count: Object.keys(files).length, bytes }
  })

/**
 * The one module the build replaces: `ui-host-embedded.ts` exports the placeholder `null`, and this `load` hook answers it with
 * the generated map. The rest of the graph is untouched.
 */
export const uiAssetsPlugin = (assets: UiAssets): Plugin => ({
  name: 'notre-plugin-ui',
  load(id) {
    if (!id.replaceAll('\\', '/').endsWith('/packages/runtime-contracts/src/ui-host-embedded.ts')) return null
    return `export const embeddedUi = ${JSON.stringify(assets.files)}\n`
  },
})
