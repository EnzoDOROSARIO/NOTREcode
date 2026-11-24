import { defineOperation } from '@maocode/kernel'
import { ToolDescriptor } from '@maocode/mcp/contracts'
import { RenderFormatterOutput, renderedFromFormatter, renderOutput } from '@maocode/mcp/render'
import { type FieldSpec, fieldsOf } from '@maocode/mcp/schema-fields'
import type { TransportClient } from '@maocode/transport/client'
import { Effect, Option, Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { classes, inlineError } from '../design/common.ts'
import { css } from '../design/css.ts'

/**
 * Every exposed operation as a palette action (golden rule 3): `tools.list` is read when the palette opens, each tool is
 * a row, choosing one opens a form generated from its input JSON Schema (the same field derivation the CLI's generated
 * flags use), and the result is shown with the exposure's `render` spec, the text `mao <group> <verb>` prints.
 */

export const PaletteTool = ToolDescriptor
export type PaletteTool = typeof PaletteTool.Type

/** The form of the tool being filled in: raw text per flag (`scope.max-calls`), and the destructive confirmation. */
export const ToolForm = Schema.Struct({
  operation: Schema.String,
  values: Schema.Record(Schema.String, Schema.String),
  confirmed: Schema.Boolean,
  error: Schema.String,
})
export type ToolForm = typeof ToolForm.Type

export const ToolResult = Schema.Struct({
  operation: Schema.String,
  lines: Schema.Array(Schema.Struct({ status: Schema.Boolean, text: Schema.String })),
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.String)),
})
export type ToolResult = typeof ToolResult.Type

export const toolFormFor = (operation: string): ToolForm => ({ operation, values: {}, confirmed: false, error: '' })

const JsonObject = Schema.Record(Schema.String, Schema.Unknown)
type JsonObject = typeof JsonObject.Type
const asObject = (value: unknown) => Option.getOrUndefined(Schema.decodeUnknownOption(JsonObject)(value))
const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))
const toJson = Schema.decodeUnknownOption(Schema.Json)

const setAt = (target: JsonObject, key: ReadonlyArray<string>, value: unknown): JsonObject => {
  const [head, ...rest] = key
  if (head === undefined) return target
  return { ...target, [head]: rest.length === 0 ? value : setAt(asObject(target[head]) ?? {}, rest, value) }
}

/** The fields a tool's form shows; the destructive opt-in is the confirmation checkbox, not a field. */
const formFields = (tool: PaletteTool) => fieldsOf(tool.inputSchema).filter(field => !field.confirm)

const confirmKey = (tool: PaletteTool) => fieldsOf(tool.inputSchema).find(field => field.confirm)?.key[0]

const isDestructive = (tool: PaletteTool) => tool.destructive || confirmKey(tool) !== undefined

/** One raw form value as the JSON the operation's schema expects, or the reason it is not. */
const valueOf = (field: FieldSpec, raw: string): { readonly value: unknown } | { readonly error: string } => {
  const text = raw.trim()
  if (field.repeated) {
    const items = text
      .split(/[\n,]/u)
      .map(item => item.trim())
      .filter(item => item !== '')
    return { value: field.type === 'integer' || field.type === 'number' ? items.map(Number) : items }
  }
  switch (field.type) {
    case 'integer':
    case 'number': {
      const number = Number(text)
      if (!Number.isFinite(number) || (field.type === 'integer' && !Number.isInteger(number)))
        return { error: `${field.flag} needs a${field.type === 'integer' ? 'n integer' : ' number'}` }
      return { value: number }
    }
    case 'boolean':
      return { value: text === 'true' }
    case 'json':
      return Option.match(parseJson(text), { onNone: () => ({ error: `${field.flag} is not JSON` }), onSome: value => ({ value }) })
    case 'string':
    case 'choice':
      return { value: raw }
  }
}

/**
 * The input object a filled form stands for: empty fields are left out, so the schema's defaults apply; a required one
 * left empty, a malformed number or JSON, or an unconfirmed destructive call is an error to show next to the form.
 */
const inputOf = (tool: PaletteTool, form: ToolForm): { readonly input: Schema.Json } | { readonly error: string } => {
  const fields = formFields(tool)
  const missing = fields.filter(field => field.required && (form.values[field.flag] ?? '').trim() === '')
  if (missing.length > 0) return { error: `fill in ${missing.map(field => field.flag).join(', ')}` }
  if (isDestructive(tool) && !form.confirmed) return { error: 'confirm first: this action destroys or overwrites something' }
  let input: JsonObject = {}
  for (const field of fields) {
    const raw = form.values[field.flag] ?? ''
    if (raw.trim() === '') continue
    const parsed = valueOf(field, raw)
    if ('error' in parsed) return parsed
    input = setAt(input, field.key, parsed.value)
  }
  const key = confirmKey(tool)
  return Option.match(toJson(key === undefined ? input : setAt(input, [key], true)), {
    onNone: () => ({ error: 'the form does not make a JSON input' }),
    onSome: json => ({ input: json }),
  })
}

/** The operation as the transport client calls it: JSON in, JSON out, validated by the server against the real schema. */
const dynamicOperation = (tool: { readonly operation: string; readonly kind: 'query' | 'mutation' }) =>
  defineOperation({ id: tool.operation, kind: tool.kind, description: tool.operation, input: Schema.Json, output: Schema.Json })

/** Calls the tool and renders its output with the exposure's `render`, falling back to pretty JSON. */
const run = (options: { readonly client: TransportClient; readonly tool: PaletteTool; readonly input: Schema.Json }) =>
  Effect.gen(function* () {
    const output = yield* options.client.invoke(dynamicOperation(options.tool), options.input)
    const spec = options.tool.render
    const base = { operation: options.tool.operation }
    if (spec === undefined) return { ...base, lines: [{ status: false, text: JSON.stringify(output, null, 2) }], columns: [], rows: [] } satisfies ToolResult
    const rendered =
      spec._tag === 'Formatter'
        ? renderedFromFormatter(
            yield* options.client
              .invoke(dynamicOperation({ operation: spec.operation, kind: 'query' }), { operation: options.tool.operation, input: options.input, output })
              .pipe(Effect.flatMap(Schema.decodeUnknownEffect(RenderFormatterOutput))),
          )
        : renderOutput({ spec, output, input: options.input })
    if (rendered === undefined) return { ...base, lines: [], columns: [], rows: [] } satisfies ToolResult
    return {
      ...base,
      lines: rendered.table === undefined ? rendered.lines : rendered.lines.slice(rendered.table.rows.length + 1),
      columns: rendered.table?.columns ?? [],
      rows: rendered.table?.rows ?? [],
    } satisfies ToolResult
  })

const styles = {
  form: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5, minHeight: 0, padding: 1.75, overflowY: 'auto' }),
  title: css.class({ margin: 0, fontSize: 'base', fontWeight: 'semibold' }),
  description: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm' }),
  control: css.class({
    minHeight: '36px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    phone: { minHeight: '44px' },
  }),
  confirm: css.class({ display: 'flex', alignItems: 'center', gap: 1, color: 'danger-ink', fontSize: 'sm', phone: { minHeight: '44px' } }),
  actions: css.class({ display: 'flex', gap: 1 }),
  button: css.class({
    minHeight: '36px',
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    cursor: 'pointer',
    phone: { minHeight: '44px', minWidth: '44px' },
  }),
  output: css.class({ margin: 0, maxHeight: '220px', overflow: 'auto', fontFamily: 'mono', fontSize: 'xs', whiteSpace: 'pre-wrap' }),
  status: css.class({ color: 'fg-muted' }),
  table: css.class({ width: '100%', borderCollapse: 'collapse', fontSize: 'xs', '& th, & td': { paddingInline: 0.75, paddingBlock: 0.5, textAlign: 'left' } }),
}

export interface ToolFormViewOptions<Message> {
  readonly tool: PaletteTool
  readonly form: ToolForm
  readonly result: ToolResult | null
  readonly running: boolean
  readonly onEdit: (key: string, value: string) => Message
  readonly onToggleConfirm: Message
  readonly onRun: Message
  readonly onBack: Message
}

const controlOf = <Message>(options: ToolFormViewOptions<Message>, field: FieldSpec, h: HtmlBuilder<Message>): Html => {
  const id = `tool-field-${field.flag.replace(/[^A-Za-z0-9_-]/gu, '-')}`
  const value = options.form.values[field.flag] ?? ''
  const edit = (next: string) => options.onEdit(field.flag, next)
  if (field.type === 'boolean')
    return h.input([h.Type('checkbox'), h.Id(id), h.AriaLabel(field.flag), h.Checked(value === 'true'), h.OnClick(edit(value === 'true' ? '' : 'true'))])
  if (field.type === 'choice')
    return h.select(
      [h.Id(id), h.AriaLabel(field.flag), h.Class(styles.control), h.OnChange(edit)],
      [
        h.option([h.Value(''), h.Selected(value === '')], ['']),
        ...field.choices.map(choice => h.option([h.Value(choice), h.Selected(choice === value)], [choice])),
      ],
    )
  if (field.type === 'json' || field.repeated)
    return h.textarea([h.Id(id), h.AriaLabel(field.flag), h.Class(styles.control), h.Rows(2), h.Value(value), h.OnInput(edit)])
  return h.input([
    h.Type(field.type === 'string' ? 'text' : 'number'),
    h.Id(id),
    h.AriaLabel(field.flag),
    h.Class(styles.control),
    h.Value(value),
    h.OnInput(edit),
  ])
}

const resultView = <Message>(result: ToolResult, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Id('tool-result'), h.Role('status')],
    [
      ...(result.columns.length === 0
        ? []
        : [
            h.table(
              [h.Class(styles.table)],
              [
                h.thead(
                  [],
                  [
                    h.tr(
                      [],
                      result.columns.map(column => h.th([], [column])),
                    ),
                  ],
                ),
                h.tbody(
                  [],
                  result.rows.map(row =>
                    h.tr(
                      [],
                      row.map(cell => h.td([], [cell])),
                    ),
                  ),
                ),
              ],
            ),
          ]),
      ...(result.lines.length === 0
        ? []
        : [
            h.pre(
              [h.Class(styles.output)],
              result.lines.map(line => h.span(line.status ? [h.Class(styles.status)] : [], [`${line.text}\n`])),
            ),
          ]),
    ],
  )

/** The palette body while a tool is chosen: its form, then its last result. */
const formView = <Message>(options: ToolFormViewOptions<Message>, h: HtmlBuilder<Message>): Html => {
  const tool = options.tool
  return h.form(
    [h.Id('tool-form'), h.Class(styles.form), h.OnSubmit(options.onRun), h.DataAttribute('operation', tool.operation)],
    [
      h.p([h.Class(styles.title)], [tool.title ?? tool.operation]),
      h.p([h.Class(styles.description)], [tool.description]),
      ...formFields(tool).map(field =>
        h.label([h.Class(styles.field)], [h.span([], [`${field.flag}${field.required ? ' *' : ''}`]), controlOf(options, field, h)]),
      ),
      ...(isDestructive(tool)
        ? [
            h.label(
              [h.Class(styles.confirm)],
              [
                h.input([h.Type('checkbox'), h.Id('tool-confirm'), h.Checked(options.form.confirmed), h.OnClick(options.onToggleConfirm)]),
                h.span([], ['Confirm']),
              ],
            ),
          ]
        : []),
      ...(options.form.error === '' ? [] : [h.p([h.Class(inlineError), h.Role('alert')], [options.form.error])]),
      h.div(
        [h.Class(styles.actions)],
        [
          h.button([h.Id('tool-run'), h.Class(styles.button), h.Type('submit'), h.Disabled(options.running)], [options.running ? 'Running…' : 'Run']),
          h.button([h.Id('tool-back'), h.Class(classes(styles.button)), h.Type('button'), h.OnClick(options.onBack)], ['Back']),
        ],
      ),
      ...(options.result === null || options.result.operation !== tool.operation ? [] : [resultView(options.result, h)]),
    ],
  )
}

/** The generated actions: their rows, the input a form stands for, the call, and the form view. */
export const PaletteTools = { inputOf, run, formView, isDestructive }
