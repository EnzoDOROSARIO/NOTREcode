import { invoke } from '@maocode/kernel'
import { Context, Effect, FileSystem, Layer, Path, type PlatformError } from 'effect'
import { FsFailure, PathOutsideWorkspace, workspaceRoot } from './contracts.ts'
import { isNotFound, toFsFailure } from './fs-errors.ts'

/**
 * The installation's default workspace root, provided once at the entry point. `workspace.root` serves it unless a
 * workspace plugin (per-thread JJ workspaces) contributes a more specific implementation.
 */
export class Workspace extends Context.Service<Workspace, { readonly root: string }>()('maocode/tools-core/Workspace') {
  static readonly layer = (root: string): Layer.Layer<Workspace> => Layer.succeed(Workspace, { root })
}

export interface Resolved {
  readonly root: string
  readonly absolute: string
  /** `/`-separated, relative to the root; `.` for the root itself. */
  readonly relative: string
}

/**
 * Resolves a tool path against the calling thread's workspace root. The lexical check refuses `..` and foreign absolute
 * paths; the real-path check refuses a symbolic link (also a dangling one) that leads outside the root.
 */
export const makeResolver = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  const outside = (input: string, root: string) =>
    new PathOutsideWorkspace({
      path: input,
      root,
      hint: `Use a path inside ${root}; paths are relative to the workspace root. Ask the user to run this outside the workspace if it is really needed.`,
    })

  // A thread's JJ workspace folder deleted by hand is the usual cause; the tools never fall back to another directory.
  const missingRoot = (root: string) =>
    new FsFailure({
      path: root,
      message: `the workspace root ${root} does not exist`,
      hint: "If it is this thread's JJ workspace, `workspaces.remove` with `force: true` and `confirm: true` forgets it and `workspaces.create` makes a new one; otherwise create the directory or fix the configured project path.",
    })

  const inside = (root: string, absolute: string) => {
    const relative = path.relative(root, absolute)
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative)) ? relative.split(path.sep).join('/') || '.' : undefined
  }

  /** Real path of the nearest existing ancestor, with the missing tail appended. */
  const realOfNearest = (absolute: string): Effect.Effect<string | undefined, PlatformError.PlatformError> =>
    Effect.gen(function* () {
      if (yield* fs.exists(absolute)) return yield* fs.realPath(absolute)
      const link = yield* Effect.option(fs.readLink(absolute))
      if (link._tag === 'Some') return undefined
      const parent = path.dirname(absolute)
      if (parent === absolute) return absolute
      const real = yield* realOfNearest(parent)
      return real === undefined ? undefined : path.join(real, path.basename(absolute))
    })

  return Effect.fn('workspace resolve')(function* (input: string) {
    const root = (yield* invoke(workspaceRoot, {})).root
    const absolute = path.isAbsolute(input) ? path.normalize(input) : path.resolve(root, input)
    const relative = inside(root, absolute)
    if (relative === undefined) return yield* outside(input, root)
    const realRoot = yield* fs.realPath(root).pipe(Effect.mapError(error => (isNotFound(error) ? missingRoot(root) : toFsFailure(root)(error))))
    const real = yield* realOfNearest(absolute).pipe(Effect.mapError(toFsFailure(input)))
    if (real === undefined || inside(realRoot, real) === undefined) return yield* outside(input, root)
    return { root, absolute, relative } satisfies Resolved
  })
})

export type Resolver = Effect.Success<typeof makeResolver>
