import { importSpecifiers } from '@notrecode/plugin-host'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { exportTarget, PackageExports } from './plugin-index.ts'

/**
 * Which other packages a running server holds a source file through (docs/guide/hot-reload.md). `notre serve --hot` replaces
 * a package's own copy of its files; a package that imports one of them by name keeps the module Node loaded first, so an
 * edit to a shared contract is only half applied until a restart. Node cannot list the ES modules it loaded, so this reads
 * the imports from disk: everything reachable from the CLI's entry and every built-in entry. That includes what a server
 * loads lazily or not at all, so it errs towards a restart.
 */

/** The imports a checkout's packages make could not be read, so which package holds a file is unknown. */
class HoldersUnreadable extends Schema.TaggedError<HoldersUnreadable>()('HoldersUnreadable', {
  reason: Schema.String,
  hint: Schema.String,
}) {
  override get message() {
    return `${this.reason}; ${this.hint}`
  }
}

const unreadable = (file: string) =>
  new HoldersUnreadable({ reason: `${file} could not be read`, hint: 'fix that file, or run notre serve --restart to apply every saved edit' })

const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ name: Schema.optionalKey(Schema.String), exports: Schema.optionalKey(PackageExports) })),
)

/** The file `subpath` maps to: the exact key, else the first `*` pattern that matches. */
const exportedFile = (exports: typeof PackageExports.Type | undefined, subpath: string) => {
  const exact = exportTarget(exports, subpath)
  if (exact !== undefined || exports === undefined || typeof exports === 'string') return exact
  for (const key of Object.keys(exports)) {
    const [before, after] = key.split('*')
    if (before === undefined || after === undefined || !subpath.startsWith(before) || !subpath.endsWith(after)) continue
    return exportTarget(exports, key)?.replaceAll('*', subpath.slice(before.length, subpath.length - after.length))
  }
  return undefined
}

export interface WorkspacePackage {
  readonly name: string | undefined
  readonly root: string
  /** The absolute file one of this package's own specifiers names; nothing for another package's. */
  readonly resolve: (specifier: string) => string | undefined
}

/** One package directory's name and exports, read as they are on disk now. */
export const readWorkspacePackage = Effect.fn('hot workspace package read')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(root, 'package.json')
  const manifest = yield* fs.readFileString(file).pipe(
    Effect.flatMap(decodeManifest),
    Effect.mapError(() => unreadable(file)),
  )
  const { name } = manifest

  return {
    name,
    root,
    resolve: specifier => {
      if (name === undefined || (specifier !== name && !specifier.startsWith(`${name}/`))) return undefined
      const target = exportedFile(manifest.exports, `.${specifier.slice(name.length)}`)
      return target === undefined ? undefined : path.join(root, target)
    },
  } satisfies WorkspacePackage
})

const workspaceDirectories = ['packages', 'plugins', 'apps']
/** `import type … from` and `export type … from`: erased before Node runs the file, so they load nothing. */
const typeOnly = /\b(?:import|export)\s+type\s[^'"`;]*?\bfrom\s*['"][^'"\n]+['"]/gu
/** The generated table a reload replaces the entries of (`reloadPlugin`): importing through it holds nothing. */
const reloadedTable = 'plugin-loaders.gen.ts'

/** Answers, for a file of the checkout at `root`, the names of the other packages a server run from it holds it through. */
export const otherHolders = Effect.fn('hot holders scan')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directories = yield* Effect.forEach(workspaceDirectories, group =>
    fs.readDirectory(path.join(root, group)).pipe(
      Effect.map(names => names.map(name => path.join(root, group, name))),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    ),
  )
  const present = yield* Effect.filter(
    directories.flat(),
    directory => fs.exists(path.join(directory, 'package.json')).pipe(Effect.orElseSucceed(() => false)),
    { concurrency: 16 },
  )
  const packages = yield* Effect.forEach(present, readWorkspacePackage, { concurrency: 16 })
  const byName = new Map(packages.flatMap(each => (each.name === undefined ? [] : [[each.name, each] as const])))
  const byRoot = new Map(packages.map(each => [each.root, each] as const))
  /** The package a file belongs to: the workspace is two levels deep, so its first two path segments name it. */
  const ownerOf = (file: string) => byRoot.get(path.join(root, ...path.relative(root, file).split(path.sep).slice(0, 2)))
  const targetOf = (from: string, specifier: string) => {
    if (specifier.startsWith('.')) return path.resolve(path.dirname(from), specifier)
    const name = specifier
      .split('/')
      .slice(0, specifier.startsWith('@') ? 2 : 1)
      .join('/')
    return byName.get(name)?.resolve(specifier)
  }

  const main = path.join(root, 'apps', 'cli', 'src', 'main.ts')
  if (!(yield* fs.exists(main).pipe(Effect.orElseSucceed(() => false)))) return yield* unreadable(main)
  const entries = packages.flatMap(each => {
    const entry = each.name === undefined ? undefined : each.resolve(`${each.name}/builtin`)
    return entry === undefined ? [] : [entry]
  })
  const imports = new Map<string, ReadonlyArray<string>>()
  let level: ReadonlyArray<string> = [main, ...entries]
  while (level.length > 0) {
    const read = yield* Effect.forEach(
      level,
      file =>
        fs.readFileString(file).pipe(
          Effect.map(source =>
            importSpecifiers(source.replace(typeOnly, '')).flatMap(specifier => {
              const target = targetOf(file, specifier)
              return target === undefined || !/\.tsx?$/u.test(target) ? [] : [target]
            }),
          ),
          Effect.option,
        ),
      { concurrency: 32 },
    )
    for (const [index, file] of level.entries())
      imports.set(
        file,
        Option.getOrElse(read[index] ?? Option.none(), () => []),
      )
    level = [...new Set(read.flatMap(targets => Option.getOrElse(targets, () => [])))].filter(target => !imports.has(target))
  }

  /** Every file another package reaches, with the names of those packages: the imported file and what it imports itself. */
  const holders = new Map<string, Set<string>>()
  for (const [from, targets] of imports) {
    const holder = ownerOf(from)
    if (holder === undefined || path.basename(from) === reloadedTable) continue
    const name = holder.name ?? path.relative(root, holder.root)
    for (const target of targets) {
      const owner = ownerOf(target)
      if (owner === holder) continue
      const pending = [target]
      for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
        const known = holders.get(file) ?? new Set<string>()
        if (known.has(name)) continue
        holders.set(file, known.add(name))
        pending.push(...(imports.get(file) ?? []).filter(each => ownerOf(each) === owner))
      }
    }
  }

  return (file: string): ReadonlyArray<string> => [...(holders.get(file) ?? [])].sort()
})
