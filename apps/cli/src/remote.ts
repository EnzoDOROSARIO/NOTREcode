/* oxlint-disable antislop/no-export-bag -- this module is the one remote-call seam: `ServerCalls` groups the HTTP and socket
   surface, but `serverTarget`, `thinServerTarget` and `invokeServer` are the pre-boot target resolution `../caller.ts`, the
   contributed runtime and the tests import by name, both from the booted runtime and from the thin path's dynamic import. */
import { type AnyOperation, type OperationDef, type StreamKind, type UnaryKind, WireError } from '@maocode/kernel'
import { layerEnvSecrets, type MaocodeConfig, Runtime, type SecretNotFound, Secrets, type SecretsShape } from '@maocode/runtime'
import { sameAddress } from '@maocode/runtime-contracts/servers'
import type { Connection } from '@maocode/sdk/client'
import { ClientInfo } from '@maocode/transport'
import { Config, Effect, type FileSystem, Option, type Path, Redacted, Schema, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Socket } from 'effect/socket'
import { diskConfig } from './disk-config.ts'
import { cliErrors, type CliFailure } from './errors.ts'
import { projectPath } from './project.ts'
import { serversOf } from './servers-config.ts'
import { served } from './served.ts'
import { version } from './version.ts'

/** Where a local CLI command reaches the installation's running `mao serve`, and the token it authenticates with. */
export interface ServerTarget {
  readonly url: string
  readonly token: string
  /**
   * The name `mao servers add` paired it under, when a pairing resolved the address: the server is another machine, so
   * a failure names the pairing the reader can repair rather than "the installation's server".
   */
  readonly server?: string
  /**
   * What this command tells the server it is, sent with every call and every stream. Self-reported and untrusted: it
   * labels the session in the server's client list, it grants nothing.
   */
  readonly client: ClientInfo
  /**
   * Where `url` came from: a flag the caller passed, the address this home's running `mao serve` recorded, or the
   * configured `server.host:server.port`. A failure names the source, so a reader knows whether to start the server,
   * pass the printed address, or look at another installation entirely. Absent on a target a thin client already holds.
   */
  readonly addressFrom?: 'flag' | 'recorded' | 'config' | undefined
  /**
   * The installation home that resolution read, named by the `config` failure so the reader knows whose record was
   * checked. Set whenever `addressFrom` is.
   */
  readonly home?: string | undefined
}

const localHost = (host: string) => (host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host)

const decodeWireError = Schema.decodeUnknownOption(WireError)

/** The `x-maocode-client` header: the same struct as `Hello.client`, encoded as JSON. */
const encodeClient = Schema.encodeSync(Schema.fromJsonString(ClientInfo))

/** The first of these environment variables that is set: a login shell exports `USER` or `USERNAME`, not both. */
const firstSet = (names: ReadonlyArray<string>) =>
  Effect.forEach(names, name => Config.option(Config.String(name)).pipe(Effect.orElseSucceed((): Option.Option<string> => Option.none()))).pipe(
    Effect.map(Option.firstSomeOf),
  )

/**
 * The machine's name as the shell prints it: `uname -n`, since a hostname is what labels a session for its owner and
 * `node:os` is not importable here. Spawned only for a remote call, and omitted when there is no `uname` or it stays
 * silent past a second: a command that cannot name its machine still reaches the server.
 */
const machineName = Effect.scoped(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(ChildProcess.make('uname', ['-n'], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' }))
    const first = yield* child.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead, Effect.timeoutOption('1 second'))
    return Option.flatMap(Option.flatten(first), line => (line.trim() === '' ? Option.none<string>() : Option.some(line.trim())))
  }),
).pipe(Effect.orElseSucceed((): Option.Option<string> => Option.none()))

/** What this CLI tells a server it is: its kind, its name, its version, and who and where it runs when the machine says. */
const clientIdentity = Effect.gen(function* () {
  const user = yield* firstSet(['USER', 'USERNAME'])
  const platform = yield* Config.option(Config.String('OSTYPE')).pipe(Effect.orElseSucceed((): Option.Option<string> => Option.none()))
  const host = yield* machineName
  let identity: ClientInfo = { kind: 'cli', name: 'mao', version }
  if (Option.isSome(user)) identity = { ...identity, user: user.value }
  if (Option.isSome(host)) identity = { ...identity, host: host.value }
  if (Option.isSome(platform)) identity = { ...identity, platform: platform.value }
  return identity
})

/**
 * One server the CLI reaches: `--remote-url` when given (a `mao serve --port 0` address), a server `mao servers add`
 * paired (`--server`), the address this home's running `mao serve` recorded, else `server.host:server.port` from config.
 * The token is the addressed server's: the first `server.tokens` entry for the installation's own address, the paired
 * entry's secret for a named server, resolved on this machine; it never leaves it.
 */
export const serverTarget = (options: {
  readonly url?: string | undefined
  readonly server?: string | undefined
}): Effect.Effect<ServerTarget, CliFailure, Runtime | Secrets | ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const runtime = yield* Runtime
    const secrets = yield* Secrets
    return yield* targetFrom({ url: options.url, server: options.server, config: runtime.config, secrets })
  }).pipe(Effect.mapError(error => (cliErrors.isCliFailure(error) ? error : cliErrors.renderError(error))))

/**
 * The address this home's running `mao serve` recorded at `<home>/servers/served.json`, or `None` when it recorded none,
 * its pid is gone or its `/health` is silent — the check `served` already makes. The read carries its own platform layer
 * (`NodeServices`): the record is a file on the host that runs `mao serve`, and one caller has no platform to lend — a
 * contributed command's server service (`ServerShape.invoke`) must require no service at all. The import is on demand,
 * like the SDK client's below, so a command that never asks where a server listens loads nothing extra.
 */
const recordedOrigin = (home: string): Effect.Effect<Option.Option<string>> =>
  Effect.promise(() => import('@effect/platform-node/NodeServices')).pipe(
    Effect.flatMap(node => served.liveOrigin(home).pipe(Effect.provide(node.layer))),
    Effect.orElseSucceed((): Option.Option<string> => Option.none()),
  )

/** The address and the token for one target, from a configuration and a secret store the caller already holds. */
const targetFrom = (options: {
  readonly url?: string | undefined
  readonly server?: string | undefined
  readonly config: MaocodeConfig
  readonly secrets: SecretsShape
}): Effect.Effect<ServerTarget, CliFailure | SecretNotFound, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const config = options.config
    if (options.server !== undefined && options.url !== undefined)
      return yield* Effect.fail(
        cliErrors.failure(
          '--server and --remote-url name two different servers',
          'Pass one: `--server <name>` for a server `mao servers add` paired, or `--remote-url <url>` for an address you know.',
          'invalid_value',
        ),
      )
    if (options.server !== undefined) {
      const paired = (yield* serversOf(config)).find(entry => entry.name === options.server)
      if (paired === undefined) {
        const names = (yield* serversOf(config)).map(entry => entry.name)
        return yield* Effect.fail(
          cliErrors.failure(
            `no server is named ${options.server}`,
            names.length === 0
              ? 'Pair one first: run `mao web login` on the server, then `mao servers add <name> <url> --code <code>` here.'
              : `Pair it with \`mao servers add ${options.server} <url> --code <code>\`, or use one of: ${names.join(', ')}.`,
            'not_found',
          ),
        )
      }
      const token = yield* options.secrets.resolve(paired.token)
      return {
        url: paired.url.replace(/\/$/, ''),
        token: Redacted.value(token),
        server: paired.name,
        client: yield* clientIdentity,
        addressFrom: 'flag',
        home: config.home,
      }
    }
    const first = config.server.tokens[0]
    if (first === undefined) {
      // The address may be one this installation already paired: `--remote-url` is what `--help` documents for a
      // `mao serve --port 0`, and telling that reader to hand-edit `server.tokens` is the one thing not to do. The
      // pairing's token stays `--server`'s to use, so this names that flag rather than reading the secret here.
      const named = options.url
      const paired = named === undefined ? undefined : (yield* serversOf(config)).find(entry => sameAddress(entry.url, named))
      return yield* Effect.fail(
        cliErrors.failure(
          'this installation has no server token, so a local command cannot reach its server',
          paired === undefined
            ? 'Add a token with `mao config edit` (server.tokens) and export the secret it references, or run `mao serve` on a loopback bind: it mints secret:SERVER_OWNER itself. A remote server can be paired with `mao servers add` instead.'
            : `That address is the server \`${paired.name}\` this installation paired: pass \`--server ${paired.name}\`, which carries its token. Pair another with \`mao servers add <name> <url> --code <code>\`.`,
        ),
      )
    }
    // A `mao serve --port 0` binds a port nobody could have configured, and records it in `<home>/servers/served.json`:
    // that record is this home's real address, and the configured one reaches whatever else listens there (on a shared
    // host, another installation's server). `liveOrigin` also refuses a record whose pid died or whose `/health` is
    // silent, so a stale record never wins over config. An explicit `--remote-url` always wins over both.
    const token = yield* options.secrets.resolve(first.token)
    const recorded = options.url === undefined ? yield* recordedOrigin(config.home) : Option.none<string>()
    const url = options.url ?? Option.getOrElse(recorded, () => `http://${localHost(config.server.host)}:${config.server.port}`)
    return {
      url: url.replace(/\/$/, ''),
      token: Redacted.value(token),
      client: yield* clientIdentity,
      addressFrom: options.url !== undefined ? 'flag' : Option.isSome(recorded) ? 'recorded' : 'config',
      home: config.home,
    }
  })

/**
 * `serverTarget` without a runtime: the configuration the files on disk hold and a secret store over the environment and
 * `<home>/secrets`. `None` when that is not enough — the token lives only in a backend store (keychain, 1Password),
 * which only a booted runtime reaches, or the configuration cannot be read — so the caller boots and gets the same
 * answer or the same error it always did. A failure that names the fix (`--server` and `--remote-url` together, an
 * unknown server name, no token at all) is final either way and fails here.
 */
export const thinServerTarget = (options: {
  readonly url?: string | undefined
  readonly server?: string | undefined
}): Effect.Effect<Option.Option<ServerTarget>, CliFailure, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const disk = yield* diskConfig({ project: yield* projectPath })
    const secrets = yield* Effect.service(Secrets).pipe(Effect.provide(layerEnvSecrets({ mapping: disk.config.secrets, homeSecrets: `${disk.home}/secrets` })))
    return Option.some(yield* targetFrom({ url: options.url, server: options.server, config: disk.config, secrets }))
  }).pipe(Effect.catch(error => (cliErrors.isCliFailure(error) ? Effect.fail(error) : Effect.succeed(Option.none<ServerTarget>()))))

/**
 * The one failure a caller meets before any operation runs. A server this installation runs is started here; a paired
 * one is another machine, so its name and the pairing commands that repair it are the only useful next step (QA remote
 * 2026-12-01: the paired case said "the installation's server … or pass --url", a flag no command takes). An address
 * that came from `server.host:server.port` says so: on a fleet host another installation's server may answer there, and
 * the fix is the address a `mao serve --port 0` printed, not a setting this reader never chose.
 */
const unreachable = (target: ServerTarget) => (error: { readonly message: string }) => {
  if (target.server !== undefined)
    return cliErrors.failure(
      `could not reach the paired server ${target.server} at ${target.url}: ${error.message}`,
      `Check that \`mao serve\` is running there and still bound to that address: \`mao servers list\` shows every pairing, and \`mao servers add ${target.server} <url> --replace\` points this one at a new address once its \`mao web login\` prints a code. This machine cannot start it.`,
      'server_unreachable',
    )
  if (target.addressFrom === 'config')
    return cliErrors.failure(
      `could not reach the installation's server at ${target.url} (server.host:server.port; no running mao serve of ${target.home ?? 'this installation'} recorded another address): ${error.message}`,
      'Start it with `mao serve`, or pass the address a `mao serve --port 0` printed with --remote-url <address> (--server <name> for a paired one).',
      'server_unreachable',
    )
  return cliErrors.failure(
    `could not reach the installation's server at ${target.url}: ${error.message}`,
    'Start it with `mao serve` on that address (config server.host/server.port).',
    'server_unreachable',
  )
}

/** The input as the transport sends it: canonical JSON, whatever the operation's input codec encodes to. */
const toJson = (operationId: string, value: unknown): Effect.Effect<Schema.Json, CliFailure> =>
  Schema.decodeUnknownEffect(Schema.Json)(value).pipe(
    Effect.mapError(error =>
      cliErrors.failure(`${operationId} input is not JSON: ${error.message}`, `Check the value against \`mao ops describe ${operationId}\`.`, 'invalid_value'),
    ),
  )

/**
 * `POST /invoke/<id>` on the target's address, keeping its query: a shared daemon scopes its runtime with `?project=`, so
 * the project must survive the path join instead of landing after the operation id.
 */
const invokeAddress = (target: ServerTarget, operationId: string) => {
  const address = new URL(target.url)
  address.pathname = `${address.pathname.replace(/\/+$/u, '')}/invoke/${operationId}`
  return address.toString()
}

/** One `POST /invoke/<id>` with an already-encoded body: a non-200 answer fails with the wire error. */
const post = (target: ServerTarget, operationId: string, input: Schema.Json): Effect.Effect<Schema.Json, WireError | CliFailure> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.post(invokeAddress(target, operationId)).pipe(
      HttpClientRequest.setHeader('authorization', `Bearer ${target.token}`),
      HttpClientRequest.setHeader('x-maocode-client', encodeClient(target.client)),
      HttpClientRequest.bodyJsonUnsafe(input),
    )
    const response = yield* client.execute(request).pipe(Effect.mapError(unreachable(target)))
    const body = yield* response.json.pipe(Effect.mapError(unreachable(target)))
    if (response.status === 200) return body
    const wire = decodeWireError(body)
    if (Option.isSome(wire)) return yield* Effect.fail(wire.value)
    return yield* Effect.fail(
      cliErrors.failure(
        `${operationId} failed with HTTP ${response.status}: ${JSON.stringify(body).slice(0, 300)}`,
        'The server and this command must run the same version; restart `mao serve` and retry.',
      ),
    )
  }).pipe(Effect.provide(FetchHttpClient.layer))

/** The operation's input encoded to JSON (its Schema validates it, naming the field and the fix), then its output decoded. */
const exchange = <I, O, E>(target: ServerTarget, operation: OperationDef<I, O, E, UnaryKind>, input: I): Effect.Effect<O, WireError | CliFailure> =>
  Schema.encodeUnknownEffect(Schema.toCodecJson(operation.input))(input).pipe(
    Effect.mapError(error =>
      cliErrors.failure(
        `${operation.id} input is not valid: ${error.message}`,
        `Check the value against \`mao ops describe ${operation.id}\`.`,
        'invalid_value',
      ),
    ),
    Effect.flatMap(body => toJson(operation.id, body)),
    Effect.flatMap(body => post(target, operation.id, body)),
    Effect.flatMap(body =>
      Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))(body).pipe(
        Effect.mapError(error =>
          cliErrors.failure(
            `${operation.id} answered a value this CLI cannot decode: ${error.message}`,
            'The server and this command must run the same version; restart `mao serve` and retry.',
          ),
        ),
      ),
    ),
  )

/**
 * The installation's HTTP surface, grouped so this module keeps three callable exports (`serverTarget`, `thinServerTarget`, `invokeServer`).
 * `wire` and `rendered` take the operation contract, so the input Schema validates a typed value before it crosses.
 */
export class ServerCalls {
  /** One call with wire failures kept: a command that reads the operation's own error needs it. */
  static readonly wire = exchange

  /** `wire` with the failure rendered the way a command prints it. */
  static readonly rendered = <I, O, E>(target: ServerTarget, operation: OperationDef<I, O, E, UnaryKind>, input: I): Effect.Effect<O, CliFailure> =>
    exchange(target, operation, input).pipe(Effect.mapError(renderedFailure))

  /** One stream over the server's WebSocket transport, its elements decoded with the operation's Schema. */
  static readonly stream = <I, O, E>(target: ServerTarget, operation: OperationDef<I, O, E, StreamKind>, input: I): Stream.Stream<O, CliFailure> =>
    overSocket(target, connection => connection.stream(operation, input))

  /** A stream by operation id with a JSON input, answering encoded elements (`ops watch`), like `invokeServer` for a call. */
  static readonly streamEncoded = (target: ServerTarget, operationId: string, input: Schema.Json): Stream.Stream<unknown, CliFailure> =>
    overSocket(target, connection => connection.streamEncoded(operationId, input))

  /** `http(s)://` is the address `mao serve` prints; its WebSocket listens on the same one as `ws(s)://`. */
  static readonly webSocketUrl = (url: string) => url.replace(/^http(s?):\/\//u, 'ws$1://')
}

/**
 * Opens the server's WebSocket transport (the one `mao tui --url` drives) for one stream. The socket lives exactly as long
 * as the stream: it closes when the stream ends, fails or is interrupted (Ctrl-C), and closing it cancels the stream on
 * the server. The SDK client is imported here, so a local command never loads it.
 */
const overSocket = <A>(target: ServerTarget, open: (connection: Connection) => Stream.Stream<A, unknown>): Stream.Stream<A, CliFailure> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const sdk = yield* Effect.promise(() => import('@maocode/sdk/client'))
      const connection = yield* sdk
        .remoteConnection(ServerCalls.webSocketUrl(target.url), { token: target.token, client: target.client })
        .pipe(Effect.mapError(error => (error._tag === 'Disconnected' ? unreachable(target)(error) : cliErrors.renderError(error))))
      return open(connection)
    }).pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal)),
  ).pipe(Stream.mapError(cliErrors.renderError))

/** The failure a command prints: a wire error rendered the way the command's own wording would, or the CLI failure as is. */
const renderedFailure = (error: WireError | CliFailure): CliFailure => (Schema.is(WireError)(error) ? cliErrors.renderCommandError(error) : error)

/**
 * One unary call over the transport's HTTP surface, with a failure rendered the way a command prints it: a command
 * names what failed, not the operation it called (`ThreadNotFound (thread nope)`), and the local call paths render the
 * same way, so one command reads the same whether it ran here or on the server.
 */
export const invokeServer = <O, I>(
  target: ServerTarget,
  operation: Pick<AnyOperation, 'id'> & { readonly output: Schema.Codec<O, unknown> },
  input: I,
  /**
   * How a wire failure renders. A generated command or a caller-less handler names what failed without the operation id
   * (`ThreadNotFound (thread nope)`); `ops run` and `mao tool` keep the id they were told to call (`renderWireError`),
   * exactly as their local call does.
   */
  options: { readonly renderError?: (error: WireError) => CliFailure } = {},
): Effect.Effect<O, CliFailure> =>
  toJson(operation.id, input).pipe(
    Effect.flatMap(body => post(target, operation.id, body)),
    Effect.flatMap(body =>
      Schema.decodeUnknownEffect(Schema.toCodecJson(operation.output))(body).pipe(
        Effect.mapError(error =>
          cliErrors.failure(
            `${operation.id} answered a value this CLI cannot decode: ${error.message}`,
            'The server and this command must run the same version; restart `mao serve` and retry.',
          ),
        ),
      ),
    ),
    Effect.mapError(error => (Schema.is(WireError)(error) ? (options.renderError ?? cliErrors.renderCommandError)(error) : error)),
  )
