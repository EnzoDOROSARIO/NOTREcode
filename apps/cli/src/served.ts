import { Host } from '@maocode/host'
import { Clock, Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { cliErrors, type CliFailure } from './errors.ts'

/**
 * The address the running `mao serve` bound, recorded at `<home>/servers/served.json` when it starts. A one-shot
 * `mao web login` reads it: a login link minted from the configured `server.host`/`server.port` alone can point at a port
 * nothing listens on (a `--port 0` server, or another process's `--port`), and printing a link that opens nothing is a
 * dead end. The daemon's slot files (`servers/<build>-<envKey>/server.json`) record the shared server, not `mao serve`.
 */
export const ServedAddress = Schema.Struct({
  schema: Schema.Literal(1),
  /** The `mao serve` pid, so an exit removes only its own record. */
  pid: Schema.Int,
  /** `http://host:port`: the bound origin, never a wildcard host (the runtime does not record one). */
  url: Schema.String,
  startedAt: Schema.Number,
})
export type ServedAddress = typeof ServedAddress.Type

const recordFile = (home: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return path.join(home, 'servers', 'served.json')
  })

const configOption = (name: string) => Config.option(Config.String(name)).pipe(Effect.orElseSucceed((): Option.Option<string> => Option.none()))

/** The installation home every `mao` command resolves: `MAOCODE_HOME`, else `$HOME/.maocode`. */
const installationHome: Effect.Effect<string, CliFailure, Path.Path> = Effect.gen(function* () {
  const path = yield* Path.Path
  const explicit = yield* configOption('MAOCODE_HOME')
  if (Option.isSome(explicit) && explicit.value.trim().length > 0) return path.resolve(explicit.value)
  const userHome = yield* configOption('HOME')
  if (Option.isSome(userHome)) return path.join(userHome.value, '.maocode')
  return yield* cliErrors.failure('no installation home', 'Set MAOCODE_HOME to the directory maocode keeps its data in.', 'config_invalid')
})

/** Records the bound address of this `mao serve`: a temporary neighbour renamed over it, mode 0600, like the slot files. */
const record = (options: { readonly home: string; readonly url: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const file = yield* recordFile(options.home)
    yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 })
    const address: ServedAddress = { schema: 1, pid: host.pid, url: options.url.replace(/\/$/u, ''), startedAt: yield* Clock.currentTimeMillis }
    yield* fs.writeFileString(`${file}.tmp`, JSON.stringify(address), { mode: 0o600 })
    yield* fs.rename(`${file}.tmp`, file)
  }).pipe(Effect.catchCause(() => Effect.void))

/** Removes this process's record when it stops, and never another `mao serve`'s. */
const forget = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const host = yield* Host
    const file = yield* recordFile(home)
    const text = yield* fs.readFileString(file).pipe(Effect.option)
    if (Option.isNone(text)) return
    const address = Schema.decodeUnknownOption(Schema.fromJsonString(ServedAddress))(text.value)
    if (Option.isSome(address) && address.value.pid === host.pid) yield* fs.remove(file, { force: true })
  }).pipe(Effect.catchCause(() => Effect.void))

/** Whether `url` answers `GET /health`: a recorded address a killed `mao serve` left behind is not a server. */
const answers = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.execute(HttpClientRequest.get(`${url}/health`)).pipe(Effect.timeoutOption('1 second'))
    return Option.isSome(response) && response.value.status === 200
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.orElseSucceed(() => false),
  )

/** The live `mao serve` origin of this home, `None` when none recorded one or it no longer answers. */
const origin = (home: string): Effect.Effect<Option.Option<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const host = yield* Host
    const file = yield* recordFile(home)
    const text = yield* fs.readFileString(file).pipe(Effect.option)
    if (Option.isNone(text)) return Option.none<string>()
    const address = Schema.decodeUnknownOption(Schema.fromJsonString(ServedAddress))(text.value)
    if (Option.isNone(address)) return Option.none<string>()
    // A recycled port can answer on the recorded address; the pid says whether this home's `mao serve` still owns it.
    if (!(yield* host.isAlive(address.value.pid))) return Option.none<string>()
    const url = address.value.url.replace(/\/$/u, '')
    if (!(yield* answers(url))) return Option.none<string>()
    return Option.some(url)
  }).pipe(Effect.catchCause(() => Effect.succeed(Option.none<string>())))

/**
 * The running `mao serve` origin `mao web login` must name. With none live, the call is refused before minting anything: a
 * code whose link opens nothing is worse than a hint that names the command to start.
 */
const requireOrigin: Effect.Effect<string, CliFailure, FileSystem.FileSystem | Path.Path> = Effect.gen(function* () {
  const home = yield* installationHome
  const live = yield* origin(home)
  if (Option.isSome(live)) return live.value
  return yield* cliErrors.failure(
    `no \`mao serve\` is running for ${home}, so a login link would open nothing`,
    'Start it with `mao serve` (it prints the address it serves), then run `mao web login` again.',
    'server_unreachable',
  )
})

/**
 * What an empty `mao web requests` adds: the home it read and whether that home's `mao serve` is up. A page asks the
 * installation that serves it, so a shell on another home (a systemd unit's `MAOCODE_HOME`) finds nobody waiting.
 */
const whereRequestsWait: Effect.Effect<string, CliFailure, FileSystem.FileSystem | Path.Path> = Effect.gen(function* () {
  const home = yield* installationHome
  const live = yield* origin(home)
  if (Option.isSome(live)) return `looked in ${home}, whose \`mao serve\` at ${live.value} records every request its page sends.`
  return `looked in ${home}, where no \`mao serve\` is running: a page asks the installation that serves it. On that machine run \`MAOCODE_HOME=<its home> mao web requests\`, or start one here with \`mao serve\`.`
})

/** The served address a one-shot command reads, as one namespace. */
export const served = { requireOrigin, record, forget, whereRequestsWait }
