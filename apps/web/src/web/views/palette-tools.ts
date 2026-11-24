import type { ToolDescriptor } from '@maocode/mcp/contracts'
import { Effect, Schema } from 'effect'
import { contractValue } from './contract-value.ts'

/**
 * Every exposed operation as a palette action (golden rule 3): `tools.list` is read when the palette opens, each tool is
 * a row, choosing one opens a form generated from its input JSON Schema (the same field derivation the CLI's generated
 * flags use), and the result is shown with the exposure's `render` spec, the text `mao <group> <verb>` prints. The
 * form, the call and the rendering live in `palette-tools-body.ts`, loaded with the first open.
 */

export const PaletteTool = contractValue<ToolDescriptor>('ToolDescriptor')
export type PaletteTool = ToolDescriptor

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
