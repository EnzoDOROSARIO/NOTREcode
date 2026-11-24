import { Option, Schema } from 'effect'

/**
 * How a channel shows an exposed operation's result as text: the CLI's generated commands, the TUI and the web palette
 * all read the `render` an exposure entry declares, so a plugin writes its human rendering once, as data.
 *
 * A template is plain text with placeholders:
 *
 * - `{path}` reads a dotted path (`{note.id}`) from the current row, falling back to the enclosing rows and the output;
 *   `{@count}` is the length of the list being rendered, `{@index}` the row's position from 1.
 * - `{path|format|format:arg}` pipes the value through formats: `time` (ISO from epoch milliseconds), `fixed:N`,
 *   `dollars` (micro-dollars), `join[:sep]`, `count[:field]` (array length, or how many have `field` truthy), `json`,
 *   `default:text` (when empty), `yes:text` / `no:text` (when truthy / falsy), `present:text` / `missing:text`,
 *   `unless:value` (empty when equal), `first` / `last` (an array's element), `pick:path` (a field of an object value).
 * - `[[…]]` is optional: it prints only when every placeholder inside it has a value (not null, missing, `''` or `[]`).
 *
 * A line whose template has placeholders and renders to nothing is left out; a literal `''` prints a blank line.
 */

/** One output line, a status line (stderr in the CLI), or a block repeated for each element of a list. */
const LeafLine = Schema.Union([Schema.String, Schema.Struct({ status: Schema.String })])

const EachLine = <Inner extends Schema.Top>(inner: Inner) =>
  Schema.Struct({
    /** Dotted path to the list; `''` is the output itself. */
    each: Schema.String,
    lines: Schema.Array(inner),
    /** Printed instead when the list is empty. */
    empty: Schema.optionalKey(Schema.String),
    /** Keeps the rows whose `field` equals the template, rendered in the enclosing row (items of one column). */
    where: Schema.optionalKey(Schema.Struct({ field: Schema.String, equals: Schema.String })),
  })

/** Two levels of `each` cover a list of rows that each list their own children (an agent and its tools). */
export const RenderLine = Schema.Union([LeafLine, EachLine(Schema.Union([LeafLine, EachLine(LeafLine)]))])
export type RenderLine = typeof RenderLine.Type

export const RenderColumn = Schema.Struct({ label: Schema.String, value: Schema.String })
export type RenderColumn = typeof RenderColumn.Type

export const TextRender = Schema.TaggedStruct('Text', { lines: Schema.Array(RenderLine) })

/** Rows under aligned column labels: a table in the web palette, padded columns in a terminal. */
export const TableRender = Schema.TaggedStruct('Table', {
  /** Dotted path to the rows; omitted is the output itself. */
  rows: Schema.optionalKey(Schema.String),
  columns: Schema.NonEmptyArray(RenderColumn),
  empty: Schema.optionalKey(Schema.String),
  /** Hint lines after the table, rendered against the output (`{@count}` is the row count). */
  after: Schema.optionalKey(Schema.Array(LeafLine)),
})

/** Rendering is another operation's job: it gets `RenderFormatterInput` and answers `RenderFormatterOutput`. */
export const FormatterRender = Schema.TaggedStruct('Formatter', { operation: Schema.NonEmptyString })

export const RenderSpec = Schema.Union([TextRender, TableRender, FormatterRender])
export type RenderSpec = typeof RenderSpec.Type

/** What a formatter operation receives: the operation it formats for, its input and its encoded output. */
export const RenderFormatterInput = Schema.Struct({ operation: Schema.String, input: Schema.Json, output: Schema.Json })
export type RenderFormatterInput = typeof RenderFormatterInput.Type

export const RenderFormatterOutput = Schema.Struct({ lines: Schema.Array(Schema.Struct({ status: Schema.Boolean, text: Schema.String })) })

/** One rendered line; `status` lines go to stderr in the CLI and are dimmed elsewhere. */
export interface RenderedLine {
  readonly status: boolean
  readonly text: string
}

/** A rendered table, kept structured so a page can draw cells; `lines` is the same table as padded text. */
export interface RenderedTable {
  readonly columns: ReadonlyArray<string>
  readonly rows: ReadonlyArray<ReadonlyArray<string>>
}

export interface Rendered {
  readonly lines: ReadonlyArray<RenderedLine>
  readonly table: RenderedTable | undefined
}

const JsonObject = Schema.Record(Schema.String, Schema.Unknown)
const asObject = (value: unknown) => Option.getOrUndefined(Schema.decodeUnknownOption(JsonObject)(value))
const asArray = (value: unknown): ReadonlyArray<unknown> | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))(value))

/** The rows a template sees, innermost first, and the list it belongs to. */
interface Scope {
  readonly frames: ReadonlyArray<unknown>
  readonly input: unknown
  readonly count: number
  readonly index: number
}

const read = (value: unknown, path: string): unknown => {
  if (path === '') return value
  return path.split('.').reduce<unknown>((current, segment) => asObject(current)?.[segment], value)
}

const lookup = (scope: Scope, path: string): unknown => {
  if (path === '@count') return scope.count
  if (path === '@index') return scope.index
  if (path === '.') return scope.frames[0]
  if (path === '@input' || path.startsWith('@input.')) return read(scope.input, path.slice('@input.'.length))
  const head = path.split('.')[0] ?? ''
  const frame = scope.frames.find(each => asObject(each) !== undefined && head in (asObject(each) ?? {}))
  return read(frame ?? scope.frames[0], path)
}

const isEmpty = (value: unknown) => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)

const text = (value: unknown): string => {
  if (isEmpty(value)) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

const truthy = (value: unknown) => !isEmpty(value) && value !== false && value !== 0

/** Applies one `|format[:arg]`; the result is still a value, so formats chain. */
const format = (value: unknown, spec: string): unknown => {
  const colon = spec.indexOf(':')
  const name = colon === -1 ? spec : spec.slice(0, colon)
  const arg = colon === -1 ? undefined : spec.slice(colon + 1)
  switch (name) {
    case 'time':
      return typeof value === 'number' ? new Date(value).toISOString() : value
    case 'fixed':
      return typeof value === 'number' ? value.toFixed(Number(arg ?? '0')) : value
    case 'dollars':
      return typeof value === 'number' ? `$${(value / 1_000_000).toFixed(2)}` : value
    case 'join':
      return (
        asArray(value)
          ?.map(text)
          .join(arg ?? ', ') ?? value
      )
    case 'count': {
      const list = asArray(value)
      if (list === undefined) return value
      return arg === undefined ? list.length : list.filter(item => truthy(read(item, arg))).length
    }
    case 'json':
      return value === undefined ? value : JSON.stringify(value)
    case 'default':
      return isEmpty(value) ? (arg ?? '') : value
    case 'yes':
      return truthy(value) ? (arg ?? '') : ''
    case 'no':
      return truthy(value) ? '' : (arg ?? '')
    case 'present':
      return isEmpty(value) ? '' : (arg ?? '')
    case 'missing':
      return isEmpty(value) ? (arg ?? '') : ''
    case 'unless':
      return text(value) === (arg ?? '') ? '' : value
    case 'first':
      return asArray(value)?.[0] ?? value
    case 'last':
      return asArray(value)?.at(-1) ?? value
    case 'pick':
      return read(value, arg ?? '')
    default:
      return value
  }
}

/** A placeholder's value after its formats, and whether it counts as present for `[[…]]`. */
const placeholder = (scope: Scope, body: string) => {
  const [path = '', ...formats] = body.split('|')
  const raw = lookup(scope, path.trim())
  const value = formats.reduce(format, raw)
  return { text: text(value), present: !isEmpty(value) }
}

interface Fill {
  readonly text: string
  /** Every placeholder had a value. */
  readonly complete: boolean
  readonly placeholders: number
}

/** Fills `{…}` placeholders and `[[…]]` optional groups (which nest). */
const fill = (template: string, scope: Scope): Fill => {
  let output = ''
  let complete = true
  let placeholders = 0
  let index = 0
  while (index < template.length) {
    if (template.startsWith('[[', index)) {
      let depth = 1
      let end = index + 2
      while (end < template.length && depth > 0) {
        if (template.startsWith('[[', end)) {
          depth += 1
          end += 2
        } else if (template.startsWith(']]', end)) {
          depth -= 1
          end += 2
        } else end += 1
      }
      const inner = fill(template.slice(index + 2, depth === 0 ? end - 2 : end), scope)
      placeholders += inner.placeholders
      if (inner.complete) output += inner.text
      index = end
      continue
    }
    const char = template[index] ?? ''
    if (char === '{') {
      const close = template.indexOf('}', index)
      if (close !== -1) {
        const value = placeholder(scope, template.slice(index + 1, close))
        placeholders += 1
        if (!value.present) complete = false
        output += value.text
        index = close + 1
        continue
      }
    }
    output += char
    index += 1
  }
  return { text: output, complete, placeholders }
}

/** A line template: `undefined` when it has placeholders and rendered to nothing. */
const line = (template: string, scope: Scope): string | undefined => {
  const filled = fill(template, scope)
  return filled.placeholders > 0 && filled.text === '' ? undefined : filled.text
}

const linesOf = (lines: ReadonlyArray<RenderLine>, scope: Scope): ReadonlyArray<RenderedLine> =>
  lines.flatMap((entry): ReadonlyArray<RenderedLine> => {
    if (typeof entry === 'string') {
      const rendered = line(entry, scope)
      return rendered === undefined ? [] : [{ status: false, text: rendered }]
    }
    if ('status' in entry) {
      const rendered = line(entry.status, scope)
      return rendered === undefined ? [] : [{ status: true, text: rendered }]
    }
    const all = asArray(lookup(scope, entry.each)) ?? []
    const where = entry.where
    const wanted = where === undefined ? undefined : fill(where.equals, scope).text
    const list = where === undefined ? all : all.filter(row => text(read(row, where.field)) === wanted)
    if (list.length === 0) {
      const rendered = entry.empty === undefined ? undefined : line(entry.empty, scope)
      return rendered === undefined ? [] : [{ status: false, text: rendered }]
    }
    return list.flatMap((row, position) =>
      linesOf(entry.lines, { frames: [row, ...scope.frames], input: scope.input, count: list.length, index: position + 1 }),
    )
  })

const pad = (cells: ReadonlyArray<string>, widths: ReadonlyArray<number>) =>
  cells
    .map((cell, column) => (column === cells.length - 1 ? cell : cell.padEnd(widths[column] ?? 0)))
    .join('  ')
    .trimEnd()

const tableOf = (spec: typeof TableRender.Type, output: unknown, input: unknown): Rendered => {
  const rows = asArray(read(output, spec.rows ?? '')) ?? []
  const root: Scope = { frames: [output], input, count: rows.length, index: 0 }
  const after = linesOf(spec.after ?? [], root)
  if (rows.length === 0) {
    const empty = spec.empty === undefined ? undefined : line(spec.empty, root)
    return { lines: [...(empty === undefined ? [] : [{ status: false, text: empty }]), ...after], table: undefined }
  }
  const columns = spec.columns.map(column => column.label)
  const cells = rows.map((row, position) =>
    spec.columns.map(column => fill(column.value, { frames: [row, output], input, count: rows.length, index: position + 1 }).text),
  )
  const widths = columns.map((label, column) => Math.max(label.length, ...cells.map(row => row[column]?.length ?? 0)))
  return {
    lines: [{ status: false, text: pad(columns, widths) }, ...cells.map(row => ({ status: false, text: pad(row, widths) })), ...after],
    table: { columns, rows: cells },
  }
}

/**
 * Renders an operation's encoded output with a `Text` or `Table` spec. A `Formatter` spec is the caller's to run (it
 * calls an operation), so it renders `undefined` here.
 */
export const renderOutput = (options: { readonly spec: RenderSpec; readonly output: unknown; readonly input?: unknown }): Rendered | undefined => {
  const spec = options.spec
  if (spec._tag === 'Formatter') return undefined
  if (spec._tag === 'Table') return tableOf(spec, options.output, options.input)
  const scope: Scope = { frames: [options.output], input: options.input, count: asArray(options.output)?.length ?? 0, index: 0 }
  return { lines: linesOf(spec.lines, scope), table: undefined }
}

/** A formatter operation's answer, as rendered lines. */
export const renderedFromFormatter = (output: typeof RenderFormatterOutput.Type): Rendered => ({ lines: output.lines, table: undefined })
