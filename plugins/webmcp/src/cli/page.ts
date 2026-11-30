import { Caller, type CallerShape, defineCliCommand, failure, Output, readInput, render } from '@maocode/cli-plugin'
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
        yield* out.line(result.page.url)
        for (const tool of result.tools) yield* out.line(`${tool.name}\t${tool.readOnly ? 'read' : 'write'}\t${tool.description ?? ''}`)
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
