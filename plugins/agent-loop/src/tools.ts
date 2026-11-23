import { type AnyOperation, isUnaryOperation, Kernel } from '@maocode/kernel'
import type { ToolSpec } from '@maocode/models/contracts'
import { Effect, Option, Schema } from 'effect'
import { AgentLoopFailure } from './contracts.ts'

/** Model tool names allow `[A-Za-z0-9_-]{1,64}`; operation ids use dots. */
export const toolNameOf = (operationId: string) => operationId.replaceAll(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)

const Parameters = Schema.Record(Schema.String, Schema.Json)
const decodeParameters = Schema.decodeUnknownEffect(Parameters)

/** JSON Schema of the operation's encoded input, which is what `invokeEncoded` decodes. */
const parametersOf = (operation: AnyOperation) =>
  Effect.gen(function* () {
    const document = Schema.toJsonSchemaDocument(operation.input)
    const raw = Object.keys(document.definitions).length > 0 ? { ...document.schema, $defs: document.definitions } : document.schema
    return yield* decodeParameters(raw)
  }).pipe(
    Effect.mapError(
      error =>
        new AgentLoopFailure({
          message: `the input schema of ${operation.id} has no JSON Schema form: ${error.message}`,
          hint: `Remove ${operation.id} from the agent's tools, or give its input a JSON-encodable Schema.`,
        }),
    ),
  )

export interface Toolset {
  readonly specs: ReadonlyArray<ToolSpec>
  /** Model tool name → operation id. */
  readonly operationOf: ReadonlyMap<string, AnyOperation>
  readonly tools: ReadonlyArray<{ readonly operationId: string; readonly toolName: string; readonly available: boolean }>
}

/** Turns an allowlist of operation ids into model tools. Operations that are not loaded or that stream are left out. */
export const toolsetFor = (allowlist: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const resolved = yield* Effect.forEach(allowlist, operationId =>
      Effect.map(Effect.option(kernel.operation(operationId)), found => ({
        operationId,
        toolName: toolNameOf(operationId),
        operation: Option.getOrUndefined(found),
      })),
    )
    const offered = resolved.flatMap(entry =>
      entry.operation !== undefined && isUnaryOperation(entry.operation) ? [{ ...entry, operation: entry.operation }] : [],
    )
    const operationOf = new Map<string, AnyOperation>()
    let clash: { readonly toolName: string; readonly first: string; readonly second: string } | undefined
    for (const entry of offered) {
      const existing = operationOf.get(entry.toolName)
      if (existing !== undefined) clash ??= { toolName: entry.toolName, first: existing.id, second: entry.operationId }
      operationOf.set(entry.toolName, entry.operation)
    }
    if (clash !== undefined)
      return yield* new AgentLoopFailure({
        message: `operations ${clash.first} and ${clash.second} map to the same tool name ${clash.toolName}`,
        hint: `Allow only one of them in the agent's tools.`,
      })
    const specs = yield* Effect.forEach(offered, entry =>
      Effect.map(parametersOf(entry.operation), (parameters): ToolSpec => {
        const description = entry.operation.description
        return description === undefined ? { name: entry.toolName, parameters } : { name: entry.toolName, description, parameters }
      }),
    )
    const tools = resolved.map(entry => ({
      operationId: entry.operationId,
      toolName: entry.toolName,
      available: offered.some(candidate => candidate.operationId === entry.operationId),
    }))
    const toolset: Toolset = { specs, operationOf, tools }
    return toolset
  })
