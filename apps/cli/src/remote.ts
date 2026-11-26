import { type AnyOperation, WireError } from '@maocode/kernel'
import { Runtime, Secrets } from '@maocode/runtime'
import { Effect, Option, Redacted, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { cliErrors, type CliFailure } from './errors.ts'

/** Where a local CLI command reaches the installation's running `mao serve`, and the token it authenticates with. */
export interface ServerTarget {
  readonly url: string
  readonly token: string
}

const localHost = (host: string) => (host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host)

const decodeWireError = Schema.decodeUnknownOption(WireError)

/**
 * The installation's own server: `--url` when given (a `mao serve --port 0` address), else `server.host:server.port`
 * from config. The token is the first `server.tokens` entry's secret, resolved on this machine; it never leaves it.
 */
export const serverTarget = (options: { readonly url?: string | undefined }): Effect.Effect<ServerTarget, CliFailure, Runtime | Secrets> =>
  Effect.gen(function* () {
    const runtime = yield* Runtime
    const config = runtime.config
    const first = config.server.tokens[0]
    if (first === undefined)
      return yield* Effect.fail(
        cliErrors.failure(
          'this installation has no server token, so a local command cannot reach its server',
          'Add server.tokens to ~/.maocode/config.json with { "token": "secret:ALIAS", "participant": { "id": "me", "kind": "human" } } and export MAOCODE_SECRET_ALIAS.',
        ),
      )
    const url = options.url ?? `http://${localHost(config.server.host)}:${config.server.port}`
    const secrets = yield* Secrets
    const token = yield* secrets.resolve(first.token)
    return { url: url.replace(/\/$/, ''), token: Redacted.value(token) }
  }).pipe(Effect.mapError(error => (cliErrors.isCliFailure(error) ? error : cliErrors.renderError(error))))

const unreachable = (target: ServerTarget) => (error: { readonly message: string }) =>
  cliErrors.failure(
    `could not reach the installation's server at ${target.url}: ${error.message}`,
    `Start it with \`mao serve\` on that address (config server.host/server.port), or pass --url with the address it printed.`,
    'server_unreachable',
  )

/**
 * One unary call over the transport's HTTP surface (`POST /invoke/<id>`), authenticated with the installation's token.
 * It decodes the operation's own output and turns a wire failure into the same actionable CLI failure a local call gets.
 * It brings its own fetch client, so the CLI loads one only for the commands that reach a server.
 */
export const invokeServer = <O>(
  target: ServerTarget,
  operation: Pick<AnyOperation, 'id'> & { readonly output: Schema.Codec<O, unknown> },
  input: unknown,
  /**
   * How a wire failure renders. A generated command or a caller-less handler names what failed without the operation id
   * (`ThreadNotFound (thread nope)`); `ops run` and `mao tool` keep the id they were told to call (`renderWireError`),
   * exactly as their local call does.
   */
  options: { readonly renderError?: (error: WireError) => CliFailure } = {},
): Effect.Effect<O, CliFailure> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.post(`${target.url}/invoke/${operation.id}`).pipe(
      HttpClientRequest.setHeader('authorization', `Bearer ${target.token}`),
      HttpClientRequest.bodyJsonUnsafe(input),
    )
    const response = yield* client.execute(request).pipe(Effect.mapError(unreachable(target)))
    const body = yield* response.json.pipe(Effect.mapError(unreachable(target)))
    if (response.status !== 200) {
      const wire = decodeWireError(body)
      // The caller picks the wording: a generated command prints what failed without the id it called
      // (`ThreadNotFound (thread nope)`), and `ops run` keeps the id. Either way, what it prints is what its local call
      // prints, so one command reads the same whether it ran here or on the server.
      if (Option.isSome(wire)) return yield* Effect.fail((options.renderError ?? cliErrors.renderCommandError)(wire.value))
      return yield* Effect.fail(
        cliErrors.failure(
          `${operation.id} failed with HTTP ${response.status}: ${JSON.stringify(body).slice(0, 300)}`,
          'The server and this command must run the same version; restart `mao serve` and retry.',
        ),
      )
    }
    return yield* Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))(body).pipe(
      Effect.mapError(error =>
        cliErrors.failure(
          `${operation.id} answered a value this CLI cannot decode: ${error.message}`,
          'The server and this command must run the same version; restart `mao serve` and retry.',
        ),
      ),
    )
  }).pipe(Effect.provide(FetchHttpClient.layer))
