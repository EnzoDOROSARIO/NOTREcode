import { Schema } from 'effect'
import { parseSync, Visitor } from 'oxc-parser'

/**
 * One plugin of the workspace and the specifiers its `exports` map publishes. A plugin is a package like any other: the
 * exports map is its contract, and everything under `src/` that the map does not name is internal.
 */
export interface PluginPackage {
  /** `plugins/<directory>`, repository-relative. */
  readonly directory: string
  /** The package name, `@notrecode/keep-awake`. */
  readonly name: string
  /** Every specifier a consumer may import: `@notrecode/keep-awake`, `@notrecode/keep-awake/contracts`. */
  readonly specifiers: ReadonlySet<string>
}

/** One source file, with the repository-relative path its importers are reported under. */
export interface SourceFile {
  readonly path: string
  readonly text: string
}

/** An import one file writes, and the line it sits on. */
interface ImportedSpecifier {
  readonly specifier: string
  readonly line: number
}

/** Why an import crossed into another plugin's files instead of its contract. */
type CrossingReason =
  /** The specifier names a subpath the other package's `exports` map does not publish. */
  | 'unexported-subpath'
  /** A relative path whose target lands inside another plugin's directory. */
  | 'relative-into-another-plugin'

/** One import that reaches into another plugin's `src/` instead of importing what that package publishes. */
export interface CrossPluginImport {
  /** The importing file, repository-relative. */
  readonly from: string
  /** Its plugin directory, `plugins/models`. */
  readonly importer: string
  /** The plugin it reaches into, `plugins/observability`. */
  readonly imported: string
  readonly specifier: string
  readonly line: number
  readonly reason: CrossingReason
}

/** One reviewed crossing kept on purpose: the file, the specifier, and why it stays. */
export const AllowedCrossing = Schema.Struct({
  from: Schema.String,
  specifier: Schema.String,
  reason: Schema.NonEmptyString,
})
export type AllowedCrossing = typeof AllowedCrossing.Type

const lineStarts = (text: string): ReadonlyArray<number> => {
  const starts = [0]
  for (let index = 0; index < text.length; index++) if (text[index] === '\n') starts.push(index + 1)
  return starts
}

const lineAt = (starts: ReadonlyArray<number>, offset: number): number => {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((starts[middle] ?? 0) <= offset) low = middle
    else high = middle - 1
  }
  return low + 1
}

/**
 * Every module specifier one file imports: a static `import`, a re-`export`, and a dynamic `import()`. Comments and
 * plain strings never count, and a type-only import counts like any other: it still names the module a plugin depends on.
 */
const importsIn = (file: SourceFile): ReadonlyArray<ImportedSpecifier> => {
  // A file without the keyword cannot import anything: the prefilter keeps the scan to the parses that can report.
  if (!file.text.includes('import') && !file.text.includes('export')) return []
  const starts = lineStarts(file.text)
  const found: Array<ImportedSpecifier> = []
  const record = (source: { readonly value?: string; readonly start: number } | null | undefined) => {
    if (source === null || source === undefined) return
    if (typeof source.value !== 'string') return
    found.push({ specifier: source.value, line: lineAt(starts, source.start) })
  }
  const parsed = parseSync(file.path, file.text, { lang: file.path.endsWith('x') ? 'tsx' : 'ts' })
  new Visitor({
    ImportDeclaration: node => record(node.source),
    ExportNamedDeclaration: node => record(node.source),
    ExportAllDeclaration: node => record(node.source),
    ImportExpression: node => record(node.source),
  }).visit(parsed.program)
  return found
}

/** The plugin directory a repository-relative path belongs to, `plugins/models`, or `undefined` outside `plugins/`. */
const pluginPathOf = (path: string): string | undefined => {
  const segments = path.split('/')
  if (segments.length < 3 || segments[0] !== 'plugins') return undefined
  return `plugins/${segments[1] ?? ''}`
}

/** A relative specifier resolved against the importing file's directory, with no `.` or `..` left. */
const resolveRelative = (from: string, specifier: string): string => {
  const base = from.split('/').slice(0, -1)
  for (const segment of specifier.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') base.pop()
    else base.push(segment)
  }
  return base.join('/')
}

/** The plugin whose package name the specifier starts with, longest name first so `@a/b-c` never matches `@a/b`. */
const ownerOf = (specifier: string, candidates: ReadonlyArray<PluginPackage>): PluginPackage | undefined =>
  [...candidates]
    .sort((left, right) => right.name.length - left.name.length)
    .find(plugin => specifier === plugin.name || specifier.startsWith(`${plugin.name}/`))

/**
 * Every import that reaches into another plugin's files instead of the contract it publishes. A plugin may import its own
 * files however it likes, and any other package (a `packages/*` library, a third-party module) is none of this check's
 * business: the rule is plugin to plugin, through the exported surface.
 */
const crossingsIn = (options: {
  readonly files: ReadonlyArray<SourceFile>
  readonly plugins: ReadonlyArray<PluginPackage>
}): ReadonlyArray<CrossPluginImport> =>
  options.files.flatMap(file => {
    const importer = pluginPathOf(file.path)
    if (importer === undefined) return []
    return importsIn(file).flatMap(({ specifier, line }): ReadonlyArray<CrossPluginImport> => {
      if (specifier.startsWith('.')) {
        const reached = pluginPathOf(resolveRelative(file.path, specifier))
        if (reached === undefined || reached === importer) return []
        return [{ from: file.path, importer, imported: reached, specifier, line, reason: 'relative-into-another-plugin' }]
      }
      const owner = ownerOf(specifier, options.plugins)
      if (owner === undefined || owner.directory === importer) return []
      // The exports map is the contract: a specifier it publishes is the plugin's public surface, anything else is not.
      if (owner.specifiers.has(specifier)) return []
      return [{ from: file.path, importer, imported: owner.directory, specifier, line, reason: 'unexported-subpath' }]
    })
  })

/** A crossing is allowed by the exact pair (`from`, `specifier`), so an edited path or specifier stops matching. */
const isAllowed = (crossing: CrossPluginImport, allow: ReadonlyArray<AllowedCrossing>): boolean =>
  allow.some(entry => entry.from === crossing.from && entry.specifier === crossing.specifier)

/** `plugins/models/src/plugin.ts:2 imports @notrecode/x/src/y (that subpath is not in the package exports)`. */
const describe = (crossing: CrossPluginImport): string =>
  `${crossing.from}:${crossing.line} imports ${crossing.specifier} (${
    crossing.reason === 'unexported-subpath' ? 'that subpath is not in the package exports' : "a relative path into another plugin's files"
  })`

/** Reading plugin imports, and judging which of them cross a plugin boundary. Pure: the test hands it the sources. */
export class PluginImports {
  static readonly of = importsIn
  static readonly pluginOf = pluginPathOf
  static readonly cross = crossingsIn
  static readonly allowed = isAllowed
  static readonly describe = describe
}
