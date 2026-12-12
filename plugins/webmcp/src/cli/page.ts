import { Caller, type CallerShape, CliSettings, defineCliCommand, failure, Output, readInput, render } from '@notrecode/cli-plugin'
import { presentation } from '@notrecode/cli-plugin/presentation'
import { Effect, Schema } from 'effect'
import { pageCallOp, pageToolsOp } from '../contracts.ts'

/**
 * A page belongs to one authenticated server: `--pairing` says which tab, and only that server's own token says the
 * caller may drive it. A call that would run in this process refuses rather than ask an operation for a pairing it cannot
 * authorize, and the row declares no capability, so the refusal costs a core boot and no plugin.
 */
const needRemote = (caller: CallerShape) =>
  caller.remote
    ? Effect.void
    : Effect.fail(
        failure('Page tools need an authenticated server connection.', 'Pass --remote (or --server); `notre webmcp pairings --remote` lists your paired tabs.'),
      )

const ToolInput = Schema.fromJsonString(Schema.JsonObject)

/** `--input` is the tool's own JSON object, so the input reaches the page in the shape a click on it would send. */
const inputOf = (input: string | undefined) =>
  input === undefined
    ? Effect.succeed({})
    : readInput(input).pipe(
        Effect.flatMap(text =>
          Schema.decodeUnknownEffect(ToolInput)(text).pipe(
            Effect.mapError(error =>
              failure(`--input is not a JSON object: ${error.message}`, 'Pass the tool input as one JSON object, or - for stdin.', 'invalid_value'),
            ),
          ),
        ),
      )

type PageToolsResult = typeof pageToolsOp.output.Type

/**
 * What `notre page tools` prints: the page it read, how many tools it registered, and then one wrapped entry per tool —
 * its name whole, whether it only reads, and what it does. The tab-joined rows this replaced put a whole paragraph on one
 * line, so a description ran off the terminal and the columns could not be lined up by eye.
 */
export class PageToolsLayout {
  static lines(result: PageToolsResult, width: number): ReadonlyArray<string> {
    const tools = result.tools
    if (tools.length === 0)
      return [
        result.page.url,
        ...presentation.emptyState({
          subject: 'no tools on this page',
          next: { command: 'notre webmcp pairings --remote' },
        }),
      ]
    const writes = tools.filter(tool => !tool.readOnly).length
    const column = Math.max(...tools.map(tool => presentation.cellWidth(tool.name)))
    return [
      result.page.url,
      `${tools.length} tools: ${tools.length - writes} read, ${writes} write`,
      ...tools.flatMap(tool =>
        presentation.keyValues([{ key: tool.name, value: `${tool.readOnly ? 'read' : 'write'} — ${tool.description ?? '(no description)'}` }], {
          width,
          indent: '  ',
          column,
        }),
      ),
    ]
  }
}

/** `notre page tools`: the WebMCP tools the paired tab registered, each with whether it only reads. */
const tools = (pairing: string | undefined) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    yield* needRemote(caller)
    const result = yield* caller.invoke(pageToolsOp, pairing === undefined ? {} : { pairing })
    yield* render(
      result,
      Effect.gen(function* () {
        const settings = yield* CliSettings
        // A terminal that reports no columns (a pipe, or nothing measured one) gets the width these screens are drawn
        // at, the same rule `notre status` follows.
        const width = settings.width === undefined || settings.width <= 0 ? 80 : settings.width
        for (const line of PageToolsLayout.lines(result, width)) yield* out.line(line)
      }),
    )
  })

/** `notre page call`: one tool on the paired tab, answering the text it returned (`{}` when it returned none). */
const call = (options: { readonly tool: string; readonly pairing: string | undefined; readonly input: string | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    yield* needRemote(caller)
    const input = yield* inputOf(options.input)
    const result = yield* caller.invoke(
      pageCallOp,
      options.pairing === undefined ? { tool: options.tool, input } : { pairing: options.pairing, tool: options.tool, input },
    )
    yield* render(result, out.line(result.text.length === 0 ? '{}' : result.text))
  })

export const pageToolsCommand = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({
    pairing: Schema.optionalKey(
      Schema.String.annotate({ description: 'Pairing id of the tab (`notre webmcp pairings` lists yours); omit it when one tab is paired.' }),
    ),
  }),
  run: ({ flags }) => tools(flags.pairing),
})

export const pageCallCommand = defineCliCommand({
  args: Schema.Struct({ tool: Schema.String.annotate({ description: 'Tool name, `notre page tools` lists them.' }) }),
  flags: Schema.Struct({
    input: Schema.optionalKey(Schema.String.annotate({ description: 'The tool input as one JSON object, or - for stdin. Defaults to {}.' })),
    pairing: Schema.optionalKey(
      Schema.String.annotate({ description: 'Pairing id of the tab (`notre webmcp pairings` lists yours); omit it when one tab is paired.' }),
    ),
  }),
  run: ({ args, flags }) => call({ tool: args.tool, pairing: flags.pairing, input: flags.input }),
})
