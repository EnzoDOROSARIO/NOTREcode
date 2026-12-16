import { Effect, Path } from 'effect'
import { WorkspaceGraph } from '../workspace-cycles/cycles.ts'
import type { IncludeDirectory, PackageScope } from './affected.ts'
import { ownerOf } from './scope.ts'

/** One workspace package a `typecheck -- <pkg>` run covers: its name and the root-tsconfig include directories it owns. */
interface PackageSelection {
  readonly packages: ReadonlyArray<PackageScope>
  /** Repo-relative directories, sorted: the generated scope config's include list. */
  readonly include: ReadonlyArray<string>
}

/** The answer of resolving CLI package tokens: a union of packages, or the refusal naming what to type instead. */
type PackageSelectionResult =
  | { readonly _tag: 'Selected'; readonly selection: PackageSelection }
  | { readonly _tag: 'Invalid'; readonly message: string; readonly hint: string }

const normalizeToken = (token: string) => token.trim().replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')

const unique = (packages: ReadonlyArray<PackageScope>) => {
  const byName = new Map<string, PackageScope>()
  for (const pkg of packages) byName.set(pkg.name, pkg)
  return [...byName.values()]
}

const ambiguous = (token: string, packages: ReadonlyArray<PackageScope>): PackageSelectionResult => ({
  _tag: 'Invalid',
  message: `package selector ${token} matches ${String(packages.length)} workspace packages: ${packages
    .map(pkg => pkg.name)
    .toSorted()
    .join(', ')}`,
  hint: 'Name one package by its full name (@notrecode/acp), its short name (acp) or its directory (plugins/a).',
})

/** One token to its package: exact name, short name, directory, then a directory inside or above packages. */
const resolveToken = (raw: string, packages: ReadonlyArray<PackageScope>): { readonly pkg: PackageScope } | { readonly invalid: PackageSelectionResult } => {
  const token = normalizeToken(raw)
  if (token === '')
    return {
      invalid: {
        _tag: 'Invalid',
        message: 'empty package selector',
        hint: 'Pass a workspace package name (@notrecode/acp), its short name (acp) or its directory (plugins/a).',
      },
    }
  const exactName = unique(packages.filter(pkg => pkg.name === token))
  if (exactName.length === 1 && exactName[0] !== undefined) return { pkg: exactName[0] }
  if (exactName.length > 1) return { invalid: ambiguous(token, exactName) }
  const exactShort = unique(packages.filter(pkg => pkg.name.split('/').at(-1) === token))
  if (exactShort.length === 1 && exactShort[0] !== undefined) return { pkg: exactShort[0] }
  if (exactShort.length > 1) return { invalid: ambiguous(token, exactShort) }
  const exactDirectory = unique(packages.filter(pkg => pkg.directory === token))
  if (exactDirectory.length === 1 && exactDirectory[0] !== undefined) return { pkg: exactDirectory[0] }
  if (exactDirectory.length > 1) return { invalid: ambiguous(token, exactDirectory) }
  const inside = packages.filter(pkg => token.startsWith(`${pkg.directory}/`)).toSorted((left, right) => right.directory.length - left.directory.length)
  if (inside[0] !== undefined) return { pkg: inside[0] }
  const under = unique(packages.filter(pkg => pkg.directory.startsWith(`${token}/`)))
  if (under.length === 1 && under[0] !== undefined) return { pkg: under[0] }
  if (under.length > 1) return { invalid: ambiguous(token, under) }
  return {
    invalid: {
      _tag: 'Invalid',
      message: `unknown package ${raw}`,
      hint: 'Pass a workspace package name (@notrecode/acp), its short name (acp) or its repo-relative directory (plugins/a).',
    },
  }
}

/**
 * Resolve `-- <pkg>...` tokens to one typecheck scope: the union of the selected packages' root-tsconfig include
 * directories. A selector is a full package name, its short name (the part after `@scope/`), its directory, or a path
 * inside a package directory; a package that owns no include directory is refused rather than silently checking nothing.
 */
export const resolvePackageTokens = (options: {
  readonly tokens: ReadonlyArray<string>
  readonly packages: ReadonlyArray<PackageScope>
  readonly include: ReadonlyArray<IncludeDirectory>
}): PackageSelectionResult => {
  if (options.tokens.length === 0)
    return {
      _tag: 'Invalid',
      message: 'no package named',
      hint: 'Pass a workspace package name (@notrecode/acp), its short name (acp) or its directory (plugins/a).',
    }
  const chosen = new Map<string, PackageScope>()
  for (const token of options.tokens) {
    const resolved = resolveToken(token, options.packages)
    if ('invalid' in resolved) return resolved.invalid
    chosen.set(resolved.pkg.name, resolved.pkg)
  }
  const selected = [...chosen.values()].toSorted((left, right) => (left.name < right.name ? -1 : 1))
  const owned = options.include.filter(entry => {
    const owner = ownerOf(entry.directory, options.packages)
    return owner !== undefined && chosen.has(owner.name)
  })
  const include = [...new Set(owned.map(entry => entry.directory))].toSorted()
  const empty = selected.filter(pkg => !owned.some(entry => ownerOf(entry.directory, options.packages)?.name === pkg.name))
  if (empty.length > 0)
    return {
      _tag: 'Invalid',
      message: `${empty.map(pkg => pkg.name).join(', ')} ${empty.length === 1 ? 'owns' : 'own'} no tsconfig include directory`,
      hint: 'Check tsconfig.json: a package with no directory selected by its include list has nothing to typecheck.',
    }
  return { _tag: 'Selected', selection: { packages: selected, include } }
}

/** The workspace packages, their repo-relative directories and their workspace dependencies. */
export const packageScopes = Effect.fn('typecheck package scopes')(function* (root: string) {
  const path = yield* Path.Path
  const manifests = yield* WorkspaceGraph.load(root)

  const edges = WorkspaceGraph.edges(manifests)
  return manifests.flatMap((manifest): ReadonlyArray<PackageScope> =>
    manifest.name === undefined
      ? []
      : [
          {
            name: manifest.name,
            directory: path.relative(root, manifest.directory).split(path.sep).join('/'),
            dependencies: edges.filter(edge => edge.from === manifest.name).map(edge => edge.to),
          },
        ],
  )
})
