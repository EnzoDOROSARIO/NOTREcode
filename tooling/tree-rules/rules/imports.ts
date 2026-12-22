import { Visitor } from 'oxc-parser'
import { lineReader, parseOnce } from '../parse.ts'
import { type TreeFile, treeRule } from '../rule.ts'

/** Every directory the workspace keeps sources in. */
const sourceRoots = /^(?:apps|packages|plugins|tooling|deploy|poc|docs|verification)\//u
const module = /\.tsx?$/u

/** One module specifier a file writes: a static import, a re-export or a literal `import()`. */
interface ImportFact {
  readonly specifier: string
  /** The line its string sits on, which differs from the statement's in a clause that spans lines. */
  readonly line: number
  /** The line its statement starts on. */
  readonly statement: number
  /** The clause binds nothing at runtime. */
  readonly typeOnly: boolean
  readonly dynamic: boolean
}

/** One specifier node of a static import or export: what it binds. */
interface ClauseSpecifier {
  readonly type: string
  readonly importKind?: string
  readonly exportKind?: string
}

/** An all-`type` named clause binds nothing at runtime; a default or namespace specifier always binds a value. */
const bindsTypesOnly = (specifiers: ReadonlyArray<ClauseSpecifier>): boolean =>
  specifiers.length > 0 && specifiers.every(specifier => (specifier.importKind ?? specifier.exportKind) === 'type')

const importsIn = (file: TreeFile): ReadonlyArray<ImportFact> => {
  // A file without either keyword cannot import anything.
  if (!file.text.includes('import') && !file.text.includes('export')) return []
  const lineOf = lineReader(file.text)
  const found: Array<ImportFact> = []
  const record = (options: {
    readonly node: number
    readonly source: { readonly value: string; readonly start: number }
    readonly typeOnly: boolean
    readonly dynamic: boolean
  }) =>
    found.push({
      specifier: options.source.value,
      line: lineOf(options.source.start),
      statement: lineOf(options.node),
      typeOnly: options.typeOnly,
      dynamic: options.dynamic,
    })
  new Visitor({
    ImportDeclaration: node =>
      void record({ node: node.start, source: node.source, typeOnly: node.importKind === 'type' || bindsTypesOnly(node.specifiers), dynamic: false }),
    ExportNamedDeclaration: node => {
      if (node.source !== null)
        record({ node: node.start, source: node.source, typeOnly: node.exportKind === 'type' || bindsTypesOnly(node.specifiers), dynamic: false })
    },
    ExportAllDeclaration: node => void record({ node: node.start, source: node.source, typeOnly: node.exportKind === 'type', dynamic: false }),
    ImportExpression: node => {
      if (node.source.type === 'Literal' && typeof node.source.value === 'string')
        record({ node: node.start, source: { value: node.source.value, start: node.source.start }, typeOnly: false, dynamic: true })
    },
  }).visit(parseOnce(file.path, file.text).program)
  return found
}

/** What the import guards judge: plugin boundaries, plugin contracts, cross-root paths and an app's plugin imports. */
export const imports = treeRule({
  id: 'imports',
  reads: path => sourceRoots.test(path) && module.test(path),
  scan: file => {
    const found = importsIn(file)
    return found.length === 0 ? undefined : found
  },
})

/**
 * The modules one file loads at runtime: value imports, value re-exports and literal lazy imports. `import type` and
 * `export type` load nothing; `import { type X }` does, because `verbatimModuleSyntax` keeps the statement.
 */
const edgesIn = (file: TreeFile, options: { readonly lazy: boolean } = { lazy: true }): ReadonlyArray<string> => {
  if (!/\b(?:import|export)\b/u.test(file.text)) return []
  const parsed = parseOnce(file.path, file.text)
  const typeOnly = (start: number, keyword: 'import' | 'export') => new RegExp(`^${keyword}\\s+type\\s`, 'u').test(file.text.slice(start, start + 16))
  const statics = parsed.module.staticImports.filter(entry => !typeOnly(entry.start, 'import')).map(entry => entry.moduleRequest.value)
  const reexports = parsed.module.staticExports
    .filter(entry => !typeOnly(entry.start, 'export'))
    .flatMap(entry => entry.entries.flatMap(exported => (exported.moduleRequest === null ? [] : [exported.moduleRequest.value])))
  const lazy = options.lazy
    ? parsed.module.dynamicImports.flatMap(entry => {
        const literal = /^\s*['"`]([^'"`$]+)['"`]\s*$/u.exec(file.text.slice(entry.moduleRequest.start, entry.moduleRequest.end))
        return literal?.[1] === undefined ? [] : [literal[1]]
      })
    : []

  return [...new Set([...statics, ...reexports, ...lazy])]
}

/** The import graph's edges, before they are resolved: what fan-in counts. */
export const edges = treeRule({
  id: 'edges',
  reads: path => sourceRoots.test(path) && module.test(path) && !path.endsWith('.d.ts'),
  scan: file => {
    const found = edgesIn(file)
    return found.length === 0 ? undefined : found
  },
})

export class ImportScan {
  static readonly of = importsIn
  static readonly edges = edgesIn
}
