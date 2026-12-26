import { type Expression, parseSync, type Program, Visitor } from 'oxc-parser'
import type { Plugin } from 'vite'

/**
 * Calls that only build a value, by the name they are imported under. Constructors only: a `Schema.asserts` or
 * `Schema.decodeUnknownSync` statement throws on purpose and must stay.
 */
const builders = new Map([
  [
    'Schema',
    new Set([
      'Struct',
      'TaggedStruct',
      'TaggedError',
      'TaggedClass',
      'Class',
      'Union',
      'Literal',
      'Literals',
      'Array',
      'NonEmptyArray',
      'Record',
      'Tuple',
      'NullOr',
      'optionalKey',
      'optional',
      'String',
      'Number',
      'Int',
      'Boolean',
      'NonEmptyString',
      'Trimmed',
      'Json',
      'Unknown',
      'fromJsonString',
      'suspend',
      'withConstructorDefault',
      'isBetween',
      'isGreaterThan',
      'isGreaterThanOrEqualTo',
      'isLessThanOrEqualTo',
      'isMaxLength',
      'isMinLength',
      'isNonEmpty',
      'isPattern',
    ]),
  ],
  ['Effect', new Set(['succeed'])],
])

const mark = '/* @__PURE__ */ '

/** The first two names of a call chain: `Schema.String.pipe(…)` and `Schema.TaggedError()(…)` start with a builder. */
const startsWithBuilder = (callee: Expression, imported: ReadonlyMap<string, string>): boolean => {
  if (callee.type === 'Identifier') return imported.get(callee.name) === 'defineOperation'
  if (callee.type === 'CallExpression') return startsWithBuilder(callee.callee, imported)
  if (callee.type !== 'MemberExpression' || callee.computed) return false
  if (callee.object.type !== 'Identifier') return callee.object.type !== 'Super' && startsWithBuilder(callee.object, imported)
  const owner = imported.get(callee.object.name)
  return owner !== undefined && callee.property.type === 'Identifier' && builders.get(owner)?.has(callee.property.name) === true
}

const importsABuilder = (module: string, name: string) =>
  (module === 'effect' && builders.has(name)) || (name === 'defineOperation' && module.startsWith('@notrecode/kernel'))

/** What the shared visitor reads and fills for the file being marked; cleared when that file's visit ends. */
let beingMarked: { readonly body: Program['body']; readonly imported: Map<string, string>; readonly starts: Set<number> } | undefined

// One visitor for every file: oxc-parser keeps each visitor it compiles, with whatever its handlers hold.
const visitor = new Visitor({
  ImportSpecifier: node => {
    if (beingMarked === undefined) return
    const name = node.imported.type === 'Identifier' ? node.imported.name : node.imported.value
    const from = beingMarked.body.find(statement => statement.type === 'ImportDeclaration' && statement.specifiers.includes(node))
    if (from?.type === 'ImportDeclaration' && importsABuilder(from.source.value, name)) beingMarked.imported.set(node.local.name, name)
  },
  CallExpression: node => {
    if (beingMarked !== undefined && startsWithBuilder(node.callee, beingMarked.imported)) beingMarked.starts.add(node.start)
  },
})

/**
 * Marks the calls that only build a contract, so the bundler drops an operation, an error or a field nothing refers to,
 * with its texts and limits. The mark allows a drop only when the result is unused: what the page refers to stays whole.
 * `treeshake.manualPureFunctions` cannot say this for `Schema.Struct`: with Effect bundled in, Rolldown turns the call into one of a
 * plain name before it compares, and no `Schema.…` entry matches.
 */
const markPureContractCalls = (code: string, id: string): string | undefined => {
  const parsed = parseSync(id, code, { lang: 'ts', sourceType: 'module' })
  if (parsed.errors.length > 0) return undefined
  const starts = new Set<number>()
  beingMarked = { body: parsed.program.body, imported: new Map(), starts }
  try {
    visitor.visit(parsed.program)
  } finally {
    beingMarked = undefined
  }
  if (starts.size === 0) return undefined
  return [...starts].toSorted((a, b) => b - a).reduce((text, at) => text.slice(0, at) + mark + text.slice(at), code)
}

export const pureContractCalls = (): Plugin => ({
  name: 'notrecode:pure-contract-calls',
  apply: 'build',
  enforce: 'pre',
  transform: {
    filter: { id: { include: /\.ts$/u, exclude: /\/node_modules\//u } },
    handler(code, id) {
      const marked = markPureContractCalls(code, id)
      return marked === undefined ? undefined : { code: marked, map: null }
    },
  },
})
