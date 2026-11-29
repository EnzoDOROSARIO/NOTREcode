import { agentInterrupt } from '@maocode/agent-loop/contracts'
import { budgetsResume } from '@maocode/budgets/contracts'
import { cliCommand } from '@maocode/mcp/cli-naming'
import { toolsList } from '@maocode/mcp/contracts'
import { RenderFormatterOutput, renderedFromFormatter, renderOutput } from '@maocode/mcp/render'
import { type FieldSpec, fieldsOf } from '@maocode/mcp/schema-fields'
import type { TransportClient } from '@maocode/transport/client'
import { Effect, Option, Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { classes, inlineError } from '../design/common.ts'
import { css } from '../design/css.ts'
import { runsApprove, runsReject } from '@maocode/runs/contracts'
import type { PaletteAction } from './palette.ts'
import { describeError } from '../errors.ts'
import type { PaletteTool, ToolForm, ToolResult } from './palette-tools.ts'

/**
 * The generated actions' form and result code, fetched with the palette's first `tools.list` (`palette-tools.ts`):
 * the field derivation and the render specs stay out of the first load.
 */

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

/**
 * The operation called by id: JSON in, JSON out, validated by the server against the real schema. Not through a
 * stand-in contract: the transport refuses a call whose contract fingerprint differs from the server's.
 */
const callById = (client: TransportClient, operation: string, input: Schema.Json) =>
  client.invokeById(operation, input).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.Json)))

/** The exposed operations, all of them or the ones named. */
const list = (client: TransportClient, operations?: ReadonlyArray<string>) =>
  client.invoke(toolsList, operations === undefined ? {} : { operations }).pipe(Effect.map(result => result.tools))

/** Calls the tool and renders its output with the exposure's `render`, falling back to pretty JSON. */
const run = (options: { readonly client: TransportClient; readonly tool: PaletteTool; readonly input: Schema.Json }) =>
  Effect.gen(function* () {
    const output = yield* callById(options.client, options.tool.operation, options.input)
    const spec = options.tool.render
    const base = { operation: options.tool.operation }
    if (spec === undefined) return { ...base, lines: [{ status: false, text: JSON.stringify(output, null, 2) }], columns: [], rows: [] } satisfies ToolResult
    const rendered =
      spec._tag === 'Formatter'
        ? renderedFromFormatter(
            yield* callById(options.client, spec.operation, { operation: options.tool.operation, input: options.input, output }).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(RenderFormatterOutput)),
            ),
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

/**
 * The refusal the transport itself sends (`packages/transport/src/exposure.ts`): this credential's grant does not reach
 * the operation, whatever the server's exposure answers. A denial a guard or a policy raises says `by` something else
 * and is a different story to tell the person.
 */
const TransportRefusal = Schema.Struct({
  _tag: Schema.Literal('OperationDenied'),
  by: Schema.Literal('transport'),
  operationId: Schema.String,
})

/**
 * What the form says when the transport refused the call for lack of grant: the operation, that this browser session may
 * not run it, and the one next step — the command that can, run where the grant exists. The wire error's own hint asks
 * for a `server.expose` config edit, which is not this session's to make. Any other failure answers `undefined` and
 * keeps its own description.
 */
const refusalOf = (error: unknown): string | undefined =>
  Option.match(Schema.decodeUnknownOption(TransportRefusal)(error), {
    onNone: () => undefined,
    onSome: refusal => `${refusal.operationId} — this browser session may not run it. Run \`${cliCommand(refusal.operationId)}\` on the host.`,
  })

/** The one line a failed call shows: a refusal for lack of grant names the command, every other failure describes itself. */
const failureOf = (error: unknown): string => refusalOf(error) ?? describeError(error)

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
/** The WebMCP call a palette action came from, for its kernel call; none for the user's own click. */
const correlated = (request: { readonly correlationId?: string }) =>
  request.correlationId === undefined ? undefined : { correlationId: request.correlationId }

/** What a palette request answered: the run's new state, a generated tool's rendered result, or why it did not run. */
type PaletteAnswer =
  | { readonly _tag: 'State'; readonly state: string }
  | { readonly _tag: 'Tool'; readonly result: ToolResult }
  | { readonly _tag: 'Failed'; readonly message: string }

const answered = (state: string): PaletteAnswer => ({ _tag: 'State', state })
const failed = (message: string): PaletteAnswer => ({ _tag: 'Failed', message })

/**
 * A palette approval, rejection, interrupt, budget resume or generated tool call, made once from the Model. It lives
 * with the palette's other calls, so the first load carries none of them; the shell turns the answer into its Messages.
 */
const answer = (client: TransportClient, request: PaletteAction) =>
  Effect.gen(function* () {
    switch (request._tag) {
      case 'Approve': {
        const result = yield* client.invoke(runsApprove, { runId: request.runId, approval: request.approval }, correlated(request))
        return answered(result.run.state)
      }
      case 'Reject': {
        const result = yield* client.invoke(
          runsReject,
          { runId: request.runId, approval: request.approval, reason: 'rejected in the command palette' },
          correlated(request),
        )
        return answered(result.run.state)
      }
      case 'Interrupt': {
        const result = yield* client.invoke(agentInterrupt, { runId: request.runId }, correlated(request))
        return answered(result.state)
      }
      case 'ResumeBudget': {
        const outcome = yield* client.invoke(budgetsResume, { id: request.budgetId }, correlated(request))
        return answered(`${outcome.resumed.length} resumed`)
      }
      case 'RunTool': {
        const tool = (yield* list(client, [request.operation]))[0]
        if (tool === undefined) return failed(`${request.operation} is no longer exposed; reopen the palette`)
        const result: PaletteAnswer = yield* run({ client, tool, input: request.input }).pipe(
          Effect.map((result): PaletteAnswer => ({ _tag: 'Tool', result })),
          Effect.catch(error => Effect.succeed(failed(failureOf(error)))),
        )
        return result
      }
      default:
        return failed('the palette asked for an action this page does not run')
    }
  })

export const PaletteTools = { list, inputOf, run, formView, isDestructive, answer, failureOf }
