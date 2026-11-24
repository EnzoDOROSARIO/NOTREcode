import { toolsList } from '@maocode/mcp/contracts'
import { Effect, Schema } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { readInput } from '../stdin.ts'

/** `mao tools`: what plugins expose as tools, the same list agents and MCP clients see (`tools.list`). */
const list = (options: { readonly include: ReadonlyArray<string> }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const catalog = yield* kernel
        .invoke(toolsList, options.include.length === 0 ? {} : { include: options.include })
        .pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        catalog,
        Effect.gen(function* () {
          for (const tool of catalog.tools) yield* out.line(`${tool.operation}\t${tool.readOnly ? 'read' : 'write'}\t${tool.description}`)
          for (const resource of catalog.resources) yield* out.line(`${resource.uri}\tresource\t${resource.description}`)
          if (catalog.tools.length === 0) yield* out.line('no tools are exposed; plugins mark them with exposeTools, or pass --include <id|prefix.*>.')
        }),
      )
    }),
  )

const JsonValue = Schema.fromJsonString(Schema.Json)

/**
 * The arguments of `mao tool`: one JSON object (or `-` for stdin), or httpie-style pairs generated from the tool's
 * input schema: `key=value` is a string, `key:=<json>` a number, boolean, array or object.
 */
const inputOf = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const [first] = args
    if (first === undefined) return {}
    if (args.length === 1 && (first === '-' || first.trimStart().startsWith('{')))
      return yield* Effect.flatMap(readInput(first), text => formats.parseJsonPayload(text)).pipe(
        Effect.mapError(error => cliErrors.failure(`the input is not JSON: ${error.message}`, 'Pass one JSON object, or key=value pairs.', 'invalid_value')),
      )
    const entries = yield* Effect.forEach(args, arg => {
      const raw = /^([^=:]+):=(.*)$/su.exec(arg)
      if (raw?.[1] !== undefined && raw[2] !== undefined) {
        const key = raw[1]
        return Schema.decodeUnknownEffect(JsonValue)(raw[2]).pipe(
          Effect.map(value => [key, value] as const),
          Effect.mapError(() =>
            cliErrors.failure(`${key}:= takes JSON, got ${raw[2]}`, `Quote strings with key=value instead, e.g. ${key}=text.`, 'invalid_value'),
          ),
        )
      }
      const pair = /^([^=]+)=(.*)$/su.exec(arg)
      if (pair?.[1] !== undefined && pair[2] !== undefined) return Effect.succeed([pair[1], pair[2]] as const)
      return Effect.fail(
        cliErrors.failure(`cannot read argument ${arg}`, 'Pass key=value (string), key:=<json> (other types), or one JSON object.', 'invalid_value'),
      )
    })
    return Object.fromEntries(entries)
  })

/** `mao tool <id> …`: calls an exposed tool; the kernel validates the input against the tool's schema. */
const call = (options: { readonly tool: string; readonly args: ReadonlyArray<string> }) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const catalog = yield* kernel.invoke(toolsList, { operations: [options.tool] }).pipe(Effect.mapError(cliErrors.renderError))
      if (catalog.tools.length === 0)
        return yield* cliErrors.failure(
          `${options.tool} is not an exposed tool`,
          '`mao tools` lists the exposed tools; `mao ops run <id>` calls any operation.',
          'not_found',
        )
      const input = yield* inputOf(options.args)
      const output = yield* kernel.invokeEncoded(options.tool, input).pipe(Effect.mapError(cliErrors.renderWireError))
      yield* out.line(yield* formats.prettyJson(output))
    }),
  )

export const tools = { list, call }
