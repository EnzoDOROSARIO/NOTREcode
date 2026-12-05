import type { CompletionSource, ToolDescriptor } from '@maocode/mcp/contracts'
import { Effect, Option, Schema } from 'effect'
import { contractValue } from './contract-value.ts'

/**
 * Every exposed operation as a palette action (golden rule 3): `tools.list` is read when the palette opens, each tool is
 * a row, choosing one opens a form generated from its input JSON Schema (the same field derivation the CLI's generated
 * flags use), and the result is shown with the exposure's `render` spec, the text `mao <group> <verb>` prints. The
 * form, the call and the rendering live in `palette-tools-body.ts`, loaded with the first open.
 */

export const PaletteTool = contractValue<ToolDescriptor>('ToolDescriptor')
export type PaletteTool = ToolDescriptor

/**
 * The form of the tool being filled in: the input built so far (what a switch, a select or a picker set), the text typed
 * in a field and not yet read (by its path, `due/day`), the destructive confirmation, and the field a step-by-step form
 * asks now.
 */
export const ToolForm = Schema.Struct({
  operation: Schema.String,
  value: Schema.Record(Schema.String, Schema.Json),
  drafts: Schema.Record(Schema.String, Schema.String),
  confirmed: Schema.Boolean,
  error: Schema.String,
  step: Schema.Number,
})
export type ToolForm = typeof ToolForm.Type

/** One row a picker offers: the value the field takes, and what a person reads. */
export const PickOption = Schema.Struct({ value: Schema.String, label: Schema.String })
export type PickOption = typeof PickOption.Type

export const ToolResult = Schema.Struct({
  operation: Schema.String,
  lines: Schema.Array(Schema.Struct({ status: Schema.Boolean, text: Schema.String })),
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.String)),
})
export type ToolResult = typeof ToolResult.Type

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** What a person reads for an operation: its exposure's title, else its id in words (`threads.rename` → Threads: Rename). */
const toolTitle = (tool: PaletteTool): string =>
  tool.title ??
  tool.operation
    .split('.')
    .map(part => capitalize(part.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').replace(/[_-]+/gu, ' ')))
    .join(': ')

/** A form not filled in yet, on its first step. */
const formFor = (operation: string): ToolForm => ({ operation, value: {}, drafts: {}, confirmed: false, error: '', step: 0 })

type CompletionSource = typeof CompletionSource.Type

const threadPicker: CompletionSource = { list: 'threads.list', rows: 'threads', label: 'title' }

/** The ids every installation can list, whatever operation asks for one: a thread by `threads.list`, as the CLI completes it. */
const wellKnownPickers = { threadId: threadPicker, thread: threadPicker } satisfies Readonly<Record<string, CompletionSource>>

/** The list whose rows a field is picked from: the exposure's own completion, else a well-known id's list. */
const pickerOf = (tool: PaletteTool, field: string): CompletionSource | undefined =>
  tool.complete?.[field] ?? (field === 'threadId' || field === 'thread' ? wellKnownPickers[field] : undefined)

const InputShape = Schema.Struct({
  required: Schema.optionalKey(Schema.Array(Schema.String)),
  properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
})

/** A field that takes an id no person knows by heart: `id`, `pairing`, `runId`… */
const opaqueId = /^(?:id|pairing|[a-z][A-Za-z]*Id)$/u

const EnumField = Schema.Struct({ enum: Schema.Array(Schema.Json) })

/**
 * Whether an operation is for the palette's everyday list (Linear's command menu, Raycast's root search): not one an
 * agent or a pairing drives (`audience: 'agents'`), and none of its required fields an id nobody can pick from a list.
 * The rest stay under `>` for power users.
 */
const forPeople = (tool: PaletteTool): boolean => {
  if (tool.audience === 'agents') return false
  const shape = Option.getOrUndefined(Schema.decodeUnknownOption(InputShape)(tool.inputSchema))
  return (shape?.required ?? []).every(
    name => !opaqueId.test(name) || pickerOf(tool, name) !== undefined || Option.isSome(Schema.decodeUnknownOption(EnumField)(shape?.properties?.[name])),
  )
}

/** What the palette reads off one operation before its form code is here: its title, whether to list it, its pickers. */
export class ToolCatalog {
  static readonly title = toolTitle
  static readonly formFor = formFor
  static readonly pickerOf = pickerOf
  static readonly forPeople = forPeople
}

type PaletteToolsBody = (typeof import('./palette-tools-body.ts'))['PaletteTools']

let loaded: PaletteToolsBody | undefined

/**
 * Fetches the form and render code once; the palette asks for it with every open, next to `tools.list`, so a row can
 * only be chosen once it is here.
 */
export const loadPaletteTools: Effect.Effect<PaletteToolsBody> = Effect.suspend(() =>
  loaded === undefined
    ? Effect.promise(() => import('./palette-tools-body.ts')).pipe(
        Effect.map(chunk => chunk.PaletteTools),
        Effect.tap(body => Effect.sync(() => (loaded = body))),
      )
    : Effect.succeed(loaded),
)

/** The form and render code if a palette open fetched it already. */
export const loadedPaletteTools = (): PaletteToolsBody | undefined => loaded
