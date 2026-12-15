import { Host, type HostShape } from '@notrecode/host'
import { hotSinceVariable, ServeRestartFailed } from '@notrecode/runtime-contracts/serve-restart'
import { Clock, Config, Effect, FileSystem, Option, Path } from 'effect'

/**
 * Node launches the source or bundle entry; a compiled binary launches itself. Bun names its embedded files
 * `/$bunfs/root/…` on macOS and Linux and `B:\~BUN\root\…` on Windows.
 */
const entryWords = (host: HostShape) =>
  host.script === undefined || /[\\/]\$bunfs[\\/]|~BUN[\\/]|[\\/]snapshot[\\/]/u.test(host.script) ? [host.execPath] : [host.execPath, host.script]

/** A local process starts its own entry, never executable words supplied over the operation wire. */
export const startSuccessor = Effect.fn('serve restart start')(
  function* (options: { readonly home: string; readonly url: string; readonly previousPid: number; readonly ownerPipe: boolean; readonly hot: boolean }) {
    const host = yield* Host
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const address = new URL(options.url)
    const log = path.join(options.home, 'logs', 'serve.log')
    yield* fs.makeDirectory(path.dirname(log), { recursive: true, mode: 0o700 })
    const [command = host.execPath, ...args] = [
      ...entryWords(host),
      'serve',
      '--successor',
      '--port',
      address.port,
      '--host',
      address.hostname.replace(/^\[|\]$/gu, ''),
      ...(options.hot ? ['--hot'] : []),
    ]
    const env = Object.fromEntries(Object.entries(yield* host.env).flatMap(([key, value]) => (value === undefined ? [] : [[key, value] as const])))
    env['NOTRECODE_HOME'] = options.home
    for (const key of ['NOTRECODE_PROFILE', 'NOTRECODE_SAFE']) {
      const value = yield* Config.option(Config.String(key)).pipe(Effect.orElseSucceed(() => Option.none<string>()))
      if (Option.isSome(value)) env[key] = value.value
    }
    if (options.hot) env[hotSinceVariable] = String(yield* Clock.currentTimeMillis)
    // The log is the successor's stdout and stderr (`Host.spawnDetached`): it outlives this server, and a crash before any
    // code of ours runs still lands in the file the failure hint names.
    const pid = yield* host.spawnDetached({
      command,
      args,
      cwd: path.resolve('.'),
      env,
      log,
      stdin: options.ownerPipe ? 'inherit' : 'ignore',
    })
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
