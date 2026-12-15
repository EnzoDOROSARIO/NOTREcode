import { Context, Effect, FileSystem, Layer, Path } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { nodeHost } from './node.ts'
import { PortableCommands } from './portable-commands.ts'
import { PortableFileSystem } from './portable-file-system.ts'
import type { Environment } from './windows-environment.ts'

/**
 * The platform an entry point builds (`NodeServices.layer`, or its own spawner, file system and path layers), made to
 * behave on Windows the way code written for macOS and Linux expects: the spawner starts `.cmd` shims and runs
 * `shell: true` in Git Bash (`PortableCommands`), and the file system waits out the transient locks Windows puts on a
 * file being renamed or removed (`PortableFileSystem`). Elsewhere it is `platform` unchanged
 * (plans/work/windows-native.md W1).
 */
const layer = <ROut, E, R>(
  platform: Layer.Layer<ROut | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path, E, R>,
  host: { readonly platform: string; readonly env: Effect.Effect<Environment> } = nodeHost,
): Layer.Layer<ROut | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path, E, R> =>
  host.platform !== 'win32'
    ? platform
    : Layer.effectContext(
        Effect.gen(function* () {
          const fs = PortableFileSystem.portable(yield* FileSystem.FileSystem, host.platform)
          const path = yield* Path.Path
          const spawner = PortableCommands.portable({
            spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
            platform: host.platform,
            fs,
            path,
            inherited: host.env,
          })

          return Context.make(FileSystem.FileSystem, fs).pipe(Context.add(ChildProcessSpawner.ChildProcessSpawner, spawner))
        }),
      ).pipe(Layer.provideMerge(platform))

/** One call at each entry point: the Windows-portable form of the platform layer it builds. */
export class PortablePlatform {
  static readonly layer = layer
}
