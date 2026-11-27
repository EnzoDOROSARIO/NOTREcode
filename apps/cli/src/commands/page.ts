import { pageCallOp, pageToolsOp } from '@maocode/webmcp/contracts'
import { Effect, Option, Schema } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { readInput } from '../stdin.ts'

interface PageCommandOptions {
  readonly pairing: string
  readonly target: RemoteTarget
}

const needRemote = (target: RemoteTarget) =>
  target._tag === 'Remote'
    ? Effect.void
    : Effect.fail(
        cliErrors.failure(
          'Page tools need an authenticated server connection.',
          'Pass --remote (or --server), then use the pairing id shown by Pair WebMCP in the selected tab.',
        ),
      )

const inputOf = (input: Option.Option<string>) =>
  Option.match(input, {
    onNone: () => Effect.succeed({}),
    onSome: raw =>
      readInput(raw).pipe(
        Effect.flatMap(text => Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.JsonObject))(text)),
        Effect.mapError(cliErrors.renderError),
      ),
  })

export const tools = (options: PageCommandOptions) =>
  needRemote(options.target).pipe(
    Effect.andThen(
      withCaller(options.target, {}, caller =>
        Effect.gen(function* () {
          const out = yield* Output
          const result = yield* caller.invoke(pageToolsOp, { pairing: options.pairing })
          yield* render(
            result,
            Effect.gen(function* () {
              yield* out.line(result.page.url)
              for (const tool of result.tools) yield* out.line(`${tool.name}\t${tool.readOnly ? 'read' : 'write'}\t${tool.description ?? ''}`)
            }),
          )
        }),
      ),
    ),
  )

export const call = (tool: string, options: PageCommandOptions & { readonly input: Option.Option<string> }) =>
  needRemote(options.target).pipe(
    Effect.andThen(
      withCaller(options.target, {}, caller =>
        Effect.gen(function* () {
          const out = yield* Output
          const input = yield* inputOf(options.input)
          const result = yield* caller.invoke(pageCallOp, { pairing: options.pairing, tool, input })
          yield* render(result, out.line(result.text.length === 0 ? '{}' : result.text))
        }),
      ),
    ),
  )
