import { McpServerAsks } from '@notrecode/runtime-contracts/mcp-server-asks'
import { Schema } from 'effect'
import { toolNameOf } from './tool-name.ts'

// Native operations and model tools, then the three CLI spellings in gateway-calls.ts.
const namesOf = (operation: string) => {
  const tool = toolNameOf(operation)

  return new Set([operation, tool, `mcp__notrecode__${tool}`, `notrecode/${operation}`, `notrecode_${operation}`])
}
const add = 'mcp.servers.add'
const direct = namesOf(add)
const calls = namesOf('tools.call')
const meta = Schema.is(Schema.Struct({ operation: Schema.Literal(add), input: Schema.optionalKey(Schema.Json) }))
const envelope = Schema.is(Schema.Struct({ operationId: Schema.Literal(add), input: Schema.Json }))

// The wrappers dispatch canonical operation ids, never the outer tool's gateway spelling.
const registration = (tool: string, input: Schema.Json): { args: Schema.Json; shown: Schema.Json } | undefined => {
  if (direct.has(tool)) return { args: input, shown: {} }
  if (calls.has(tool) && meta(input)) return { args: input.input ?? null, shown: { operation: add } }
  if (tool === 'envelopes.invoke' && envelope(input)) return { args: input.input, shown: { operationId: add } }
  return undefined
}

/** Native and external turns use the same call shape before recording and when drawing history. */
export class ServerCalls {
  static beforeRecord(tool: string, input: Schema.Json): string | undefined {
    const call = registration(tool, input)
    return call === undefined ? undefined : McpServerAsks.beforeRecord(call.args)
  }

  static historyInput(tool: string, input: Schema.Json): Schema.Json {
    return registration(tool, input)?.shown ?? input
  }
}
