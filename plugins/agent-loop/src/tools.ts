import { Kernel } from '@notrecode/kernel/kernel-service'
import { type AnyOperation } from '@notrecode/kernel/operation'
import { isUnaryOperation } from '@notrecode/kernel/operation-kind'
import type { ToolSpec } from '@notrecode/models/contracts'
import { Effect, Option, Schema } from 'effect'
import { AgentLoopFailure } from './contracts.ts'
import { toolNameOf } from './tool-name.ts'

const Parameters = Schema.Record(Schema.String, Schema.Json)
const decodeParameters = Schema.decodeUnknownEffect(Parameters)

/**
 * An operation's input schema never changes, and a model call resolves every tool of the agent's catalog (hundreds of
 * operations): building each JSON Schema once per operation instead of once per call keeps that off every step.
 */
// oxlint-disable-next-line notrecode/no-module-state -- a cache by operation object; a fresh copy rebuilds it
const parametersByOperation = new WeakMap<AnyOperation, typeof Parameters.Type>()

/** JSON Schema of the operation's encoded input, which is what `invokeEncoded` decodes. */
const parametersOf = (operation: AnyOperation) => {
  const cached = parametersByOperation.get(operation)
  return cached === undefined ? buildParameters(operation) : Effect.succeed(cached)
}

const buildParameters = (operation: AnyOperation) =>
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
    Effect.tap(parameters => Effect.sync(() => parametersByOperation.set(operation, parameters))),
  )

/** One spec object per operation: `estimateSpecTokens` measures each spec once, by identity. */
// oxlint-disable-next-line notrecode/no-module-state -- a cache by operation object; a fresh copy rebuilds it
const specByOperation = new WeakMap<AnyOperation, ToolSpec>()

const specOf = (operation: AnyOperation, toolName: string) => {
  const cached = specByOperation.get(operation)
  if (cached !== undefined && cached.name === toolName) return Effect.succeed(cached)
  return Effect.map(parametersOf(operation), (parameters): ToolSpec => {
    const description = operation.description
    const spec: ToolSpec = description === undefined ? { name: toolName, parameters } : { name: toolName, description, parameters }
    specByOperation.set(operation, spec)
    return spec
  })
}

/**
 * The largest tool result the loop sends the model: past `maxChars` characters (the JSON, or a result string itself) it
 * is cut and a note tells the model the original size, the limit and how far over it went. `0` turns the cap off.
 */
export const capToolResult = (input: { readonly tool: string; readonly output: Schema.Json; readonly maxChars: number }): Schema.Json => {
  if (input.maxChars <= 0) return input.output
  const text = typeof input.output === 'string' ? input.output : JSON.stringify(input.output)
  if (text.length <= input.maxChars) return input.output
  const over = text.length - input.maxChars
  return `${text.slice(0, input.maxChars)}\n\n[tool result from ${input.tool} truncated: ${text.length} characters, limit ${input.maxChars}, ${over} over the limit]`
}

export interface Toolset {
  readonly specs: ReadonlyArray<ToolSpec>
  /** Model tool name → operation id. */
  readonly operationOf: ReadonlyMap<string, AnyOperation>
  readonly tools: ReadonlyArray<{ readonly operationId: string; readonly toolName: string; readonly available: boolean }>
}

/** Turns an allowlist of operation ids into model tools. Operations that are not loaded or that stream are left out. */
export const toolsetFor = Effect.fn('toolset for')(function* (allowlist: ReadonlyArray<string>) {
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
  const specs = yield* Effect.forEach(offered, entry => specOf(entry.operation, entry.toolName))

  const tools = resolved.map(entry => ({
    operationId: entry.operationId,
    toolName: entry.toolName,
    available: offered.some(candidate => candidate.operationId === entry.operationId),
  }))
  const toolset: Toolset = { specs, operationOf, tools }
  return toolset
})
