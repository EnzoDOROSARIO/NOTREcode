import { agentInterrupt } from '@maocode/agent-loop/contracts'
import { budgetsResume } from '@maocode/budgets/contracts'
import { toolsList } from '@maocode/mcp/contracts'
import { RenderFormatterOutput, renderedFromFormatter, renderOutput } from '@maocode/runtime-contracts/render'
import { type FieldSpec, fieldsOf } from '@maocode/runtime-contracts/schema-fields'
import { PageCommandRuns } from '@maocode/runtime-contracts/ui'
import { copyText } from '@maocode/web-plugin/clipboard'
import type { TransportClient } from '@maocode/transport/client'
import { Effect, Option, Schema } from 'effect'
import { runsApprove, runsReject, runsResume, runsRetry } from '@maocode/runs/contracts'
import type { PaletteAction } from './palette.ts'
import { describeError } from '../errors.ts'
import { resumedNote, resumedRunNote } from '@maocode/budgets/resume-notes'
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

/** Why one text value is not a value of a field's type, after the name of what it should have been (`needs an integer`). */
const scalarOf = (field: FieldSpec, raw: string): { readonly value: unknown } | { readonly reason: string } => {
  const text = raw.trim()
  switch (field.type) {
    case 'integer':
    case 'number': {
      const number = Number(text)
      if (!Number.isFinite(number) || (field.type === 'integer' && !Number.isInteger(number)))
        return { reason: `needs a${field.type === 'integer' ? 'n integer' : ' number'}` }
      return { value: number }
    }
    case 'boolean':
      return { value: text === 'true' }
    case 'json':
      return Option.match(parseJson(text), { onNone: () => ({ reason: 'is not JSON' }), onSome: value => ({ value }) })
    case 'string':
    case 'choice':
      return { value: raw }
  }
}

/**
 * One raw form value as the JSON the operation's schema expects, or the reason it is not. A repeated field is one value
 * per comma or newline, and each of them is checked as a lone value would be: a bad token names the field and the item,
 * so nothing the server would reject is dispatched. An empty token is not a value and keeps the blank-field policy.
 */
const valueOf = (field: FieldSpec, raw: string): { readonly value: unknown } | { readonly error: string } => {
  if (!field.repeated) {
    const scalar = scalarOf(field, raw)
    return 'reason' in scalar ? { error: `${field.flag} ${scalar.reason}` } : scalar
  }
  const items = raw
    .trim()
    .split(/[\n,]/u)
    .map(item => item.trim())
    .filter(item => item !== '')
  const values: Array<unknown> = []
  for (const [index, item] of items.entries()) {
    const scalar = scalarOf(field, item)
    if ('reason' in scalar) return { error: `${field.flag} item ${index + 1} ${scalar.reason}` }
    values.push(scalar.value)
  }
  return { value: values }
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
    onSome: refusal =>
      `${refusal.operationId} — this browser session may not run it. Run \`mao tool ${refusal.operationId} '<json>'\` on the host, supplying the tool input.`,
  })

/** The one line a failed call shows: a refusal for lack of grant names the command, every other failure describes itself. */
const failureOf = (error: unknown): string => refusalOf(error) ?? describeError(error)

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

/** A `Copy` page command's answer: its text onto the clipboard, or why nothing was copied. */
const copied = (options: { readonly answer: Schema.Json; readonly field: string; readonly operation: string }) => {
  const text = PageCommandRuns.copiedTextOf(options.answer, options.field)
  if (text === undefined)
    return Effect.succeed(failed(`${options.operation} answered no ${options.field} to copy: run \`mao ${options.operation.replace('.', ' ')}\` to see why.`))
  return Effect.map(copyText(text), done => (done ? answered('') : failed(`The browser refused the clipboard: copy it by hand: ${text}`)))
}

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
        return answered(resumedNote(outcome))
      }
      case 'ResumeRun': {
        // One held run: the mode the island's button names is the command that continues it, and the same note says so.
        const resumed = { budgetId: request.budgetId, runId: request.runId, mode: request.mode }
        yield* request.mode === 'paused'
          ? client.invoke(runsResume, { runId: request.runId }, correlated(request))
          : client.invoke(runsRetry, { runId: request.runId }, correlated(request))
        return answered(resumedRunNote(resumed))
      }
      // A plugin's page command (`PageCommand.run`): the operation by id, decoded and checked on the server as any call.
      case 'Operation': {
        const copy = request.copy
        const result: PaletteAnswer = yield* client.invokeById(request.operation, request.input, correlated(request)).pipe(
          Effect.flatMap(answer => (copy === undefined ? Effect.succeed(answered('')) : copied({ answer, field: copy, operation: request.operation }))),
          Effect.catch(error => Effect.succeed(failed(failureOf(error)))),
        )
        return result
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

/** The generated actions: their fields, the input a form stands for, the call and its answer. */
export const PaletteTools = { list, inputOf, run, formFields, isDestructive, answer, failureOf }
