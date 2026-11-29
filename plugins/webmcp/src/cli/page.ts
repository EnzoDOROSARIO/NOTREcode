import { Caller, type CallerShape, CliSettings, defineCliCommand, failure, Output, readInput, render } from '@maocode/cli-plugin'
import { presentation } from '@maocode/cli-plugin/presentation'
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
        failure(
          'Page tools need an authenticated server connection.',
          'Pass --remote (or --server), then use the pairing id shown by Pair WebMCP in the selected tab.',
        ),
      )

/**
 * `--pairing` was required by the flag the hand-written command declared. It is an optional key here because a required
 * field makes the contributed help print `(required)` in front of the description, and the recorded CLI evidence for
 * `mao page call` (`apps/cli/artifacts/page-cli-refusal.txt`) has no such word: the module refuses a missing one in the
 * words the parser itself used for it (`mao page tools needs --pairing`).
 */
const pairingOf = (route: string, pairing: string | undefined) =>
  pairing === undefined
    ? Effect.fail(
        failure(
          `mao ${route} needs --pairing`,
          `Run \`mao ${route} --help\` for its arguments and flags; \`mao guide commands\` lists every command.`,
          'missing_required',
        ),
      )
    : Effect.succeed(pairing)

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
 * What `mao page tools` prints: the page it read, how many tools it registered, and then one wrapped entry per tool —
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
          next: { command: 'Pair WebMCP in the tab and pass the id it shows as --pairing <id>' },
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

/** `mao page tools`: the WebMCP tools the paired tab registered, each with whether it only reads. */
const tools = (pairing: string | undefined) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const authorized = yield* pairingOf('page tools', pairing)
    yield* needRemote(caller)
    const result = yield* caller.invoke(pageToolsOp, { pairing: authorized })
    yield* render(
      result,
      Effect.gen(function* () {
        const settings = yield* CliSettings
        // A terminal that reports no columns (a pipe, or nothing measured one) gets the width these screens are drawn
        // at, the same rule `mao status` follows.
        const width = settings.width === undefined || settings.width <= 0 ? 80 : settings.width
        for (const line of PageToolsLayout.lines(result, width)) yield* out.line(line)
      }),
    )
  })

/** `mao page call`: one tool on the paired tab, answering the text it returned (`{}` when it returned none). */
const call = (options: { readonly tool: string; readonly pairing: string | undefined; readonly input: string | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    const authorized = yield* pairingOf('page call', options.pairing)
    yield* needRemote(caller)
    const input = yield* inputOf(options.input)
    const result = yield* caller.invoke(pageCallOp, { pairing: authorized, tool: options.tool, input })
    yield* render(result, out.line(result.text.length === 0 ? '{}' : result.text))
  })

export const pageToolsCommand = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({
    pairing: Schema.optionalKey(Schema.String.annotate({ description: 'Exact id shown by Pair WebMCP in the selected browser tab.' })),
  }),
  run: ({ flags }) => tools(flags.pairing),
})

export const pageCallCommand = defineCliCommand({
  args: Schema.Struct({ tool: Schema.String.annotate({ description: 'Tool name, `mao page tools` lists them.' }) }),
  flags: Schema.Struct({
    input: Schema.optionalKey(Schema.String.annotate({ description: 'The tool input as one JSON object, or - for stdin. Defaults to {}.' })),
    pairing: Schema.optionalKey(Schema.String.annotate({ description: 'Exact id shown by Pair WebMCP in the selected browser tab.' })),
  }),
  run: ({ args, flags }) => call({ tool: args.tool, pairing: flags.pairing, input: flags.input }),
})
