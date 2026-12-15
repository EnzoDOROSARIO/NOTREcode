import { type InvokeError } from '@notrecode/kernel/errors'
import { invoke, type Kernel } from '@notrecode/kernel/kernel-service'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'

type Json = typeof Schema.Json.Type

export interface Located {
  readonly absolute: string
  /** `/`-separated, relative to the root. */
  readonly relative: string
}

const JsonObject = Schema.Record(Schema.String, Schema.Json)
const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObject))

/** Path, root and small-file helpers shared by formatting and diagnostics. */
export class WorkspacePaths {
  /** A workspace-relative (or rooted absolute) path, or undefined when it would leave the root. */
  static locate(input: { readonly root: string; readonly path: Path.Path; readonly file: string }): Located | undefined {
    const absolute = input.path.isAbsolute(input.file) ? input.path.normalize(input.file) : input.path.resolve(input.root, input.file)
    const relative = input.path.relative(input.root, absolute)
    if (relative === '' || relative.startsWith('..') || input.path.isAbsolute(relative)) return undefined
    return { absolute, relative: relative.split(input.path.sep).join('/') }
  }

  /** The calling thread's workspace root, from the `workspace.root` operation so a workspace plugin can replace it. */
  static readonly rootOf: Effect.Effect<string, InvokeError, Kernel> = Effect.map(invoke(workspaceRoot, {}), output => output.root)

  static uriOf(input: { readonly path: Path.Path; readonly absolute: string }): Effect.Effect<string> {
    return input.path.toFileUrl(input.absolute).pipe(
      Effect.map(url => url.href),
      Effect.orDie,
    )
  }

  /** Directories from `from` up to `root`, nearest first; `root` itself when `from` is inside it. */
  static ancestors(input: { readonly path: Path.Path; readonly from: string; readonly root: string }): ReadonlyArray<string> {
    const dirs: Array<string> = []
    let current = input.path.resolve(input.from)
    while (true) {
      dirs.push(current)
      if (current === input.root) break
      const parent = input.path.dirname(current)
      if (parent === current) break
      current = parent
    }
    return dirs
  }

  /** Reads a text file when it exists and is not huge; undefined otherwise. */
  static readSmallText(input: {
    readonly fs: FileSystem.FileSystem
    readonly absolute: string
    readonly limitBytes: number
  }): Effect.Effect<string | undefined> {
    return Effect.gen(function* () {
      const stat = yield* Effect.option(input.fs.stat(input.absolute))
      if (stat._tag === 'None' || stat.value.type === 'Directory') return undefined
      if (Number(stat.value.size) > input.limitBytes) return undefined
      return yield* Effect.option(input.fs.readFileString(input.absolute)).pipe(Effect.map(Option.getOrUndefined))
    })
  }

  /** A JSON object from untrusted text (package.json), never a thrown parse error. */
  static manifest(text: string): Record<string, Json> | undefined {
    return Option.getOrUndefined(decodeManifest(text))
  }

  static dependencyNames(manifest: Record<string, Json> | undefined): ReadonlyArray<string> {
    if (manifest === undefined) return []
    const names: Array<string> = []
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      const value = manifest[field]
      if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
      for (const name of Object.keys(value)) names.push(name)
    }
    return names
  }
}
