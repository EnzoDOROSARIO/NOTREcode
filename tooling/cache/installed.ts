import { Effect, FileSystem, Option, Path } from 'effect'
import { Digest } from 'effect/crypto'
import { Base64 } from 'effect/encoding'
import { digest } from './inputs.ts'

/**
 * What a test named under a workspace package's own `node_modules`, as it is on disk. git tracks none of it, and the
 * installed lockfile in every key says what should be there, not what is: an edited file, a package a stopped install
 * left out and a folder a tool added all keep the lockfile. A package a test only imports is not traced, so for that one,
 * and for everything under the root `node_modules`, the lockfile still speaks alone.
 */
export type Installed = (input: { readonly path: string; readonly names: boolean }) => Effect.Effect<string>

export const isInstalledPath = (path: string) => /\/node_modules(?:\/|$)/u.test(path)

/** One reader per look at the checkout: it remembers its answers, so a run asks a fresh one afterwards. */
export const installedIn = Effect.fn('cache installed reader')(function* (cwd: string) {
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path | Digest.Digest>()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  /** Every name under a folder with the target of each link: a link is named, never followed. */
  const namesUnder = (folder: string): Effect.Effect<ReadonlyArray<string>> =>
    Effect.gen(function* () {
      const entries = yield* fs.readDirectory(folder)
      const found = yield* Effect.forEach(entries, name =>
        Effect.gen(function* () {
          const at = path.join(folder, name)
          const target = yield* Effect.option(fs.readLink(at))
          if (Option.isSome(target)) return [`${name} -> ${target.value}`]
          if ((yield* fs.stat(at)).type !== 'Directory') return [name]

          return [`${name}/`, ...(yield* namesUnder(at)).map(inner => `${name}/${inner}`)]
        }),
      )

      return found.flat().sort()
    }).pipe(Effect.orElseSucceed(() => ['unreadable']))

  const stateOf = Effect.fn('cache installed state')(function* (input: { readonly path: string; readonly names: boolean }) {
    const at = path.join(cwd, input.path)
    const info = yield* Effect.option(fs.stat(at))
    if (Option.isNone(info)) return 'absent'
    if (info.value.type === 'Directory') return input.names ? `folder ${yield* digest(yield* namesUnder(at))}` : 'folder'
    if (info.value.type !== 'File') return info.value.type
    const bytes = yield* Effect.option(fs.readFile(at))

    return Option.isNone(bytes) ? 'unreadable' : `file ${yield* digest([Base64.encode(bytes.value)])}`
  })
  const seen = new Map<string, string>()

  const installed: Installed = input =>
    Effect.gen(function* () {
      const id = `${input.names} ${input.path}`
      const known = seen.get(id)
      if (known !== undefined) return known
      const state = yield* stateOf(input).pipe(Effect.provideContext(services), Effect.orDie)
      seen.set(id, state)

      return state
    })
  return installed
})
