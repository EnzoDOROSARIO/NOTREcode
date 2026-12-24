import { type Expression, type Function as FunctionNode, type FunctionBody, parseSync, Visitor } from 'oxc-parser'

/** One SQL statement as a source file writes it: values as `?`, constants and fragments filled in. */
export interface SourceStatement {
  readonly file: string
  readonly line: number
  readonly sql: string
  /** The statement with every optional part: what names it, also for its shortest form. */
  readonly whole: string
  /** The reason a `whole-table-read: <why>` comment in front of the statement gives for reading a whole table. */
  readonly mark: string | undefined
  /** It stands in a migration (`{ id: '003-…', run: … }`) and runs once per database. */
  readonly once: boolean
}

/** A repository path and its text; `read` answers `undefined` for a file that is not there. */
export type ReadSource = (file: string) => string | undefined

interface Span {
  readonly start: number
  readonly end: number
}

interface Named {
  readonly within: Span
  readonly node: Expression | FunctionNode
}

interface Source {
  readonly file: string
  /** What each name of the file stands for, with the block it holds in. */
  readonly names: ReadonlyMap<string, ReadonlyArray<Named>>
  readonly imports: ReadonlyMap<string, string>
  readonly found: ReadonlyArray<{ readonly start: number; readonly node: Expression }>
  readonly marks: ReadonlyArray<{ readonly end: number; readonly why: string }>
  readonly migrations: ReadonlyArray<Span>
  readonly text: string
}

const schemaWord = /^\s*(?:CREATE|ALTER|DROP)\s+(?:TABLE|UNIQUE|INDEX|VIRTUAL|TRIGGER|VIEW)\b/u
const markWord = /whole-table-read:\s*(\S[\s\S]*)/u
const migrationId = /^\d{3}-/u
const statement = /^(?:SELECT|WITH|INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/iu
/** Fragments nest a few deep; a name that stands for itself would nest for ever. */
const deepest = 12

/** `./contracts.ts` seen from `plugins/runs/src/journal.ts`; a package's own name is another package's business. */
const beside = (file: string, specifier: string) => {
  if (!specifier.startsWith('.')) return undefined
  const parts = file.split('/').slice(0, -1)
  for (const part of specifier.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '.') parts.push(part)
  }

  return parts.join('/')
}

/** A name as Effect's SQL client writes it: `s.thread_id` is a column of `s`. */
const quoted = (name: string) => `"${name.replaceAll('.', '"."')}"`

const parse = (file: string, text: string): Source => {
  const names = new Map<string, Array<Named>>()
  const blocks: Array<Span> = [{ start: 0, end: text.length }]
  const objects: Array<Span> = []
  const migrations: Array<Span> = []
  const enter = (node: Span) => {
    blocks.push(node)
  }
  const leave = () => {
    blocks.pop()
  }
  const name = (as: string, node: Expression | FunctionNode) => {
    const [whole] = blocks
    const within = blocks.at(-1) ?? whole
    if (within !== undefined) names.set(as, [...(names.get(as) ?? []), { within, node }])
  }
  const imports = new Map<string, string>()
  const found: Array<{ readonly start: number; readonly node: Expression }> = []
  const parsed = parseSync(file, text)
  new Visitor({
    ImportDeclaration: node => {
      const from = beside(file, node.source.value)
      if (from !== undefined) for (const specifier of node.specifiers) imports.set(specifier.local.name, from)
    },
    VariableDeclarator: node => {
      if (node.id.type === 'Identifier' && node.init !== null) name(node.id.name, node.init)
    },
    FunctionDeclaration: node => {
      if (node.id !== null) name(node.id.name, node)
    },
    Property: node => {
      if (node.key.type !== 'Identifier' || node.key.name !== 'id' || node.value.type !== 'Literal') return
      const around = objects.at(-1)
      if (around !== undefined && typeof node.value.value === 'string' && migrationId.test(node.value.value)) migrations.push(around)
    },
    ObjectExpression: node => {
      objects.push(node)
    },
    'ObjectExpression:exit': () => {
      objects.pop()
    },
    BlockStatement: enter,
    'BlockStatement:exit': leave,
    TaggedTemplateExpression: node => {
      if (node.tag.type === 'Identifier' && node.tag.name === 'sql') found.push({ start: node.start, node })
    },
    // Some migrations keep their statements in a list of strings and run them one by one.
    Literal: node => {
      if (typeof node.value === 'string' && schemaWord.test(node.value)) found.push({ start: node.start, node })
    },
    TemplateLiteral: node => {
      if (schemaWord.test(node.quasis[0]?.value.raw ?? '')) found.push({ start: node.start, node })
    },
    CallExpression: node => {
      if (node.callee.type !== 'MemberExpression' || node.callee.property.type !== 'Identifier' || node.callee.property.name !== 'unsafe') return
      const [text] = node.arguments
      if (text !== undefined && text.type !== 'SpreadElement') found.push({ start: node.start, node })
    },
  }).visit(parsed.program)

  const marks = parsed.comments.flatMap(comment => {
    const why = markWord.exec(comment.value)?.[1]?.trim()

    return why === undefined ? [] : [{ end: comment.end, why }]
  })

  return { file, names, imports, found: outermost(found), marks, migrations, text }
}

/** In order of the file; a string inside a statement that is already read (`sql.unsafe('…')`) is not a second one. */
const outermost = (found: Source['found']) => {
  const ordered = found.toSorted((a, b) => a.start - b.start)
  const text = (node: Expression) => node.type === 'Literal' || node.type === 'TemplateLiteral'

  return ordered.filter(({ node }) => !text(node) || !ordered.some(other => !text(other.node) && other.node.start <= node.start && other.node.end >= node.end))
}

/** What a name stands for at a place of its file: the declaration in the closest block around it. */
const namedAt = (source: Source, name: string, at: number) =>
  source.names
    .get(name)
    ?.filter(each => each.within.start <= at && at <= each.within.end)
    .reduce<Named | undefined>((closest, each) => (closest === undefined || each.within.start > closest.within.start ? each : closest), undefined)?.node

/** A statement with optional parts is read twice: with all of them, and with none. */
type Form = 'long' | 'short'

const picked = (form: Form, texts: ReadonlyArray<string | undefined>) =>
  texts.reduce<string | undefined>((best, text) => {
    if (text === undefined || best === undefined) return text ?? best

    return (form === 'long' ? text.length > best.length : text.length < best.length) ? text : best
  }, undefined)

/** What a function answers: its expression, or the first `return` at the top of its body. */
const answerOf = (body: Expression | FunctionBody): Expression | undefined =>
  body.type === 'BlockStatement' ? (body.body.find(step => step.type === 'ReturnStatement')?.argument ?? undefined) : body

/**
 * The SQL statements a repository's source files write, one runnable text each (from audit A's collector, 2026-12-24).
 * A constant is looked up in its file or the file it is imported from, and a value becomes `?`. A statement with optional
 * parts answers two texts, with all of them and with none: an `AND` left out can cost the index, an `OR` added too.
 * The forms between are not read. A text only the running code knows stays a `?` in a place SQLite refuses: the caller sees it fail.
 */
export const sourceStatements = (files: ReadonlyArray<string>, read: ReadSource): ReadonlyArray<SourceStatement> => {
  const sources = new Map<string, Source | undefined>()
  const sourceOf = (file: string) => {
    if (!sources.has(file)) {
      const text = read(file)
      sources.set(file, text === undefined ? undefined : parse(file, text))
    }

    return sources.get(file)
  }

  /** `raw`: the text goes into the SQL as it is (`sql.literal`), so a string is SQL and not a value. */
  const written = (source: Source, node: Expression | FunctionNode | undefined, raw: boolean, depth: number, form: Form): string | undefined => {
    if (node === undefined || depth > deepest) return undefined
    const next = (inner: Expression | FunctionNode | undefined, asRaw = raw) => written(source, inner, asRaw, depth + 1, form)
    switch (node.type) {
      case 'TemplateLiteral':
        return raw
          ? filled(
              source,
              node.quasis.map(part => part.value.cooked ?? part.value.raw),
              node.expressions,
              true,
              depth,
              form,
            )
          : undefined
      case 'TaggedTemplateExpression':
        return node.tag.type === 'Identifier' && node.tag.name === 'sql'
          ? filled(
              source,
              node.quasi.quasis.map(part => part.value.cooked ?? part.value.raw),
              node.quasi.expressions,
              false,
              depth,
              form,
            )
          : undefined
      case 'Literal':
        return raw && (typeof node.value === 'string' || typeof node.value === 'number') ? String(node.value) : undefined
      case 'Identifier': {
        const named = namedAt(source, node.name, node.start)
        if (named !== undefined) return next(named)
        const from = source.imports.get(node.name)
        const other = from === undefined ? undefined : sourceOf(from)

        return other === undefined ? undefined : written(other, namedAt(other, node.name, 0), raw, depth + 1, form)
      }
      case 'ArrowFunctionExpression':
      case 'FunctionDeclaration':
      case 'FunctionExpression':
        return node.body === null ? undefined : next(answerOf(node.body))
      case 'ConditionalExpression':
        return picked(form, [next(node.consequent), next(node.alternate)])
      case 'LogicalExpression':
        return picked(form, [next(node.left), next(node.right)])
      case 'BinaryExpression': {
        const [left, right] = [node.left.type === 'PrivateIdentifier' ? undefined : next(node.left), next(node.right)]

        return raw && node.operator === '+' && left !== undefined && right !== undefined ? left + right : undefined
      }
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSNonNullExpression':
      case 'ParenthesizedExpression':
        return next(node.expression)
      case 'CallExpression':
        return called(source, node, raw, depth, form)
      default:
        return undefined
    }
  }

  const called = (
    source: Source,
    node: Extract<Expression, { readonly type: 'CallExpression' }>,
    raw: boolean,
    depth: number,
    form: Form,
  ): string | undefined => {
    const [first] = node.arguments
    const argument = first === undefined || first.type === 'SpreadElement' ? undefined : first
    const { callee } = node
    if (callee.type === 'Identifier') {
      const name = callee.name === 'sql' ? written(source, argument, true, depth + 1, form) : undefined

      return callee.name === 'sql' ? name && quoted(name) : written(source, callee, raw, depth + 1, form)
    }
    if (callee.type !== 'MemberExpression' || callee.property.type !== 'Identifier') return undefined
    const method = callee.property.name
    if (method === 'join' && raw && callee.object.type === 'ArrayExpression') {
      const parts = callee.object.elements.map(part =>
        part === null || part.type === 'SpreadElement' ? undefined : written(source, part, true, depth + 1, form),
      )
      const between = written(source, argument, true, depth + 1, form) ?? ','

      return parts.some(part => part === undefined) ? undefined : parts.join(between)
    }
    if (callee.object.type !== 'Identifier' || callee.object.name !== 'sql') return undefined
    if (method === 'unsafe' || method === 'literal') return written(source, argument, true, depth + 1, form)
    if (method === 'in') return node.arguments.length > 1 ? `${quoted(written(source, argument, true, depth + 1, form) ?? '?')} IN (?, ?)` : '(?, ?)'
    if (method === 'and' || method === 'or') {
      const texts = conditions(source, argument, depth + 1, form)

      return texts.length === 0 ? '(1 = 1)' : `(${texts.join(method === 'and' ? ' AND ' : ' OR ')})`
    }

    return undefined
  }

  /** The conditions of a list given to `sql.and` or `sql.or`, with those a spread adds. */
  const conditions = (source: Source, node: Expression | FunctionNode | undefined, depth: number, form: Form): ReadonlyArray<string> => {
    if (node === undefined || depth > deepest) return []
    const next = (inner: Expression | FunctionNode | undefined) => conditions(source, inner, depth + 1, form)
    switch (node.type) {
      case 'ArrayExpression':
        return node.elements.flatMap(part => {
          if (part === null) return []

          return part.type === 'SpreadElement' ? next(part.argument) : (written(source, part, false, depth + 1, form) ?? [])
        })
      case 'ConditionalExpression': {
        const [one, other] = [next(node.consequent), next(node.alternate)]

        return one.join().length > other.join().length === (form === 'long') ? one : other
      }
      case 'ParenthesizedExpression':
        return next(node.expression)
      case 'Identifier':
        return next(namedAt(source, node.name, node.start))
      case 'ArrowFunctionExpression':
      case 'FunctionDeclaration':
      case 'FunctionExpression':
        return node.body === null ? [] : next(answerOf(node.body))
      case 'CallExpression': {
        if (node.callee.type === 'Identifier') return next(node.callee)
        const [each] = node.arguments
        if (node.callee.type !== 'MemberExpression' || node.callee.property.type !== 'Identifier' || each === undefined || each.type === 'SpreadElement')
          return []
        if (node.callee.property.name === 'flatMap') return next(each)
        // One condition per value given: one stands for all.
        const one = node.callee.property.name === 'map' ? written(source, each, false, depth + 1, form) : undefined

        return one === undefined ? [] : [one]
      }
      default:
        return []
    }
  }

  const filled = (source: Source, texts: ReadonlyArray<string>, expressions: ReadonlyArray<Expression>, raw: boolean, depth: number, form: Form) =>
    texts.reduce(
      (text, part, index) => text + (written(source, expressions[index - 1], raw, depth + 1, form) ?? (/\bIN\s*$/iu.test(text) ? '(?, ?)' : '?')) + part,
    )

  return files.flatMap(file => {
    const source = sourceOf(file)
    if (source === undefined) return []

    const statements = source.found.flatMap(({ start, node }) => {
      const read = (form: Form) =>
        written(source, node, node.type === 'Literal' || node.type === 'TemplateLiteral', 0, form)
          ?.replace(/\s+/gu, ' ')
          .trim()
      const whole = read('long')

      return whole === undefined || !statement.test(whole) ? [] : [{ start, whole, forms: [...new Set([whole, read('short') ?? whole])] }]
    })

    return statements.flatMap(({ start, whole, forms }, index) => {
      // A mark speaks for the first statement after it, and for that one only.
      const before = statements[index - 1]?.start ?? -1
      const mark = source.marks.findLast(each => each.end <= start && each.end > before)

      const line = source.text.slice(0, start).split('\n').length
      const once = source.migrations.some(each => each.start <= start && start <= each.end)

      return forms.map((sql): SourceStatement => ({ file, line, sql, whole, mark: mark?.why, once }))
    })
  })
}
