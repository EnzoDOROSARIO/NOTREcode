import { Host, type HostShape } from '@notrecode/host'
import { SourcePin } from '@notrecode/host/source-revision'
import type { ServerSocket } from '@notrecode/runtime'
import { hotSinceVariable, ServeRestartFailed } from '@notrecode/runtime-contracts/serve-restart'
import { Clock, Config, Effect, FileSystem, Option, Path, Record, Result, Schema } from 'effect'
import { ChildProcess, ChildProcessSpawner, CommandLine } from 'effect/process'
import { heapFlags } from './node-flags.ts'
import { successorHotFlags } from './serve-hot.ts'
import { serviceUnit } from './serve-unit.ts'

/** Node launches the source or bundle entry; a compiled binary launches itself. A serve that runs out of heap writes
 * snapshots of it first, so the next out-of-memory crash names its retainer instead of only its size. */
export const entryWords = (host: HostShape, diagnostics: string) =>
  host.script === undefined || host.script.includes('/$bunfs/') || host.script.includes('/snapshot/')
    ? [host.execPath]
    : [host.execPath, ...heapFlags, '--heapsnapshot-near-heap-limit=2', `--diagnostic-dir=${diagnostics}`, host.script]

/**
 * The successor keeps the port, and the `--host` only when one was given: a bind the config chose is chosen again, so the
 * pair screen's Wi-Fi press (`server.lan.enabled`) moves a loopback serve to the LAN instead of pinning loopback.
 */
export const successorArguments = (options: { readonly port: string; readonly host: string | undefined; readonly hot: boolean; readonly pinned: boolean }) => [
  'serve',
  '--successor',
  '--port',
  options.port,
  ...(options.host === undefined ? [] : ['--host', options.host]),
  ...successorHotFlags(options.hot),
  // The successor stays on the revision it starts from in its turn.
  ...(options.pinned ? ['--pinned'] : []),
]

/**
 * When the server that handed over started this one (`hotSinceVariable`), taken out of this process's environment: left
 * there, every agent, tool and scratch `notre serve --hot` this server starts would inherit it and replay saves it never
 * missed. `undefined` when no server handed over, and on a second call.
 */
export const takeHotSince = Effect.sync(() => {
  const value = takeVariable(hotSinceVariable)
  const since = Number(value)

  return value !== undefined && value !== '' && Number.isSafeInteger(since) ? since : undefined
})

/**
 * The turn whose shell started this server, taken out of the environment: left there, a terminal the person opens in the
 * page would inherit it, and their own `notre` commands would count as that agent's.
 */
export const dropTurn = Effect.sync(() => {
  for (const name of ['NOTRE_THREAD_ID', 'NOTRE_AGENT_ID', 'NOTRE_RUN_ID', 'NOTRE_HOME']) takeVariable(name)
})

const takeVariable = (name: string) => {
  const env = globalThis.process?.env
  const value = env?.[name]
  if (env !== undefined) delete env[name]

  return value
}

/** Tells a successor that it inherited the listening socket, and of which address: both servers accept from it, so the port never closes. */
const socketVariable = 'NOTRECODE_SERVE_SOCKET'
/** Where the successor finds that socket: the first descriptor after the standard three. */
const socketDescriptor = 3
const SocketAddress = Schema.fromJsonString(Schema.Struct({ host: Schema.String, port: Schema.Int }))

/** The socket the server that started this one handed it, taken out of the environment like `takeHotSince`. */
export const takeServeSocket = Effect.sync((): ServerSocket | undefined =>
  Option.getOrUndefined(
    Option.map(Schema.decodeUnknownOption(SocketAddress)(takeVariable(socketVariable)), address => ({ ...address, descriptor: socketDescriptor })),
  ),
)

/** A local process starts its own entry, never executable words supplied over the operation wire. */
export const startSuccessor = Effect.fn('serve restart start')(
  function* (options: {
    readonly home: string
    readonly url: string
    /** The `--host` this server was given; none when it bound what the config names, which the successor reads again. */
    readonly host: string | undefined
    readonly previousPid: number
    readonly ownerPipe: boolean
    readonly hot: boolean
    readonly profile?: string | undefined
    /** This server's listening socket, for the successor to inherit. */
    readonly socket?: ServerSocket | undefined
  }) {
    const host = yield* Host
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const address = new URL(options.url)
    const log = path.join(options.home, 'logs', 'serve.log')
    const diagnostics = path.join(options.home, 'diagnostics')
    yield* fs.makeDirectory(path.dirname(log), { recursive: true, mode: 0o700 })
    yield* fs.makeDirectory(diagnostics, { recursive: true, mode: 0o700 })
    const words = [
      ...entryWords(host, diagnostics),
      ...successorArguments({ port: address.port, host: options.host, hot: options.hot, pinned: SourcePin.revision() !== undefined }),
    ]
    const command = Result.getOrThrow(CommandLine.join(words, { format: 'posix' }))
    const quotedLog = Result.getOrThrow(CommandLine.quote(log, { format: 'posix' }))
    const env = Record.filter(yield* host.env, (value): value is string => value !== undefined)
    env['NOTRECODE_HOME'] = options.home
    if (options.profile !== undefined) env['NOTRECODE_PROFILE'] = options.profile
    for (const key of options.profile === undefined ? ['NOTRECODE_PROFILE', 'NOTRECODE_SAFE'] : ['NOTRECODE_SAFE']) {
      const value = yield* Config.option(Config.String(key)).pipe(Effect.orElseSucceed(() => Option.none<string>()))
      if (Option.isSome(value)) env[key] = value.value
    }
    // The unit's label and socket are held in the server's memory, not inherited (`./serve-unit.ts`): only this successor gets them.
    Object.assign(env, serviceUnit.successorEnvironment())
    if (options.hot) env[hotSinceVariable] = String(yield* Clock.currentTimeMillis)
    const { socket } = options
    if (socket !== undefined) env[socketVariable] = Schema.encodeSync(SocketAddress)({ host: socket.host, port: socket.port })
    const pid = yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(`exec ${command} >>${quotedLog} 2>&1`, {
            shell: '/bin/sh',
            cwd: path.resolve('.'),
            env,
            extendEnv: false,
            detached: true,
            stdin: options.ownerPipe ? 'inherit' : 'ignore',
            stdout: 'ignore',
            stderr: 'ignore',
            windowsHide: true,
            ...(socket === undefined ? {} : { additionalFds: { [`fd${socketDescriptor}`]: socket.descriptor } }),
          }),
        )
        yield* child.unref

        return Number(child.pid)
      }),
    )

    return { previousPid: options.previousPid, nextPid: pid, url: options.url, log }
  },
  Effect.mapError(
    error =>
      new ServeRestartFailed({
        message: `the next \`notre serve\` could not be started: ${error.message}`,
        hint: 'Check that the installation home is writable, then run `notre serve --restart`; the old server keeps serving meanwhile.',
      }),
  ),
)
