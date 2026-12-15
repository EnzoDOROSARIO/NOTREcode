import { Effect, Schema, type Stream } from 'effect'

/** The signals notrecode sends or listens to. */
export type HostSignal = 'SIGINT' | 'SIGTERM' | 'SIGKILL' | 'SIGHUP' | 'SIGUSR2'

/**
 * One address a local interface holds: what a server bound to a wildcard address is reachable at. `internal` marks
 * loopback and other host-only interfaces.
 */
export interface HostAddress {
  readonly address: string
  readonly family: 'IPv4' | 'IPv6'
  readonly internal: boolean
}

export class HostSignalFailed extends Schema.TaggedError<HostSignalFailed>()('HostSignalFailed', {
  pid: Schema.Number,
  signal: Schema.String,
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('Check that the process still runs (it may have exited already) and that this user may signal it.')),
  ),
}) {}

export class HostSpawnFailed extends Schema.TaggedError<HostSpawnFailed>()('HostSpawnFailed', {
  command: Schema.String,
  message: Schema.String,
  hint: Schema.String.pipe(
    Schema.withConstructorDefault(Effect.succeed('Check that the program exists and that the log file and working directory are writable, then retry.')),
  ),
}) {}

/**
 * A child that outlives the process starting it, with its output appended to a file: a daemon, or the `notre serve` that
 * takes a port over. The file is the child's own stdout and stderr, so its last words (a crash before any code of ours
 * runs included) survive the terminal that started it.
 */
export interface DetachedSpawn {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  /** The whole environment of the child: nothing is inherited beyond it. */
  readonly env: Readonly<Record<string, string>>
  /** Appended to, created `0600` when missing. */
  readonly log: string
  /** Whether stdout goes to the log too, or nowhere. Default: the log. */
  readonly stdout?: 'log' | 'ignore' | undefined
  /** `inherit` hands this process's stdin to the child (a test owner pipe). Default: none. */
  readonly stdin?: 'inherit' | 'ignore' | undefined
}

/**
 * What the running host offers that Effect has no service for. Command-line arguments and terminal checks are
 * `Stdio`, single variables are `Config`, spawning is `effect/process`: this covers only the rest.
 */
export interface HostShape {
  /** A snapshot of every environment variable, for a child that must inherit the whole environment. */
  readonly env: Effect.Effect<Readonly<Record<string, string | undefined>>>
  readonly pid: number
  /** The executable running this module, so a child can be started on the same runtime. */
  readonly execPath: string
  /** The script the runtime was started with (`argv[1]`), absent for a compiled binary or off Node. `Stdio.args` holds the arguments after it. */
  readonly script: string | undefined
  /** `darwin`, `linux`, `win32`, … or `unknown` off Node. */
  readonly platform: string
  /** `arm64`, `x64`, … or `unknown` off Node. */
  readonly arch: string
  /** The Node version (`24.1.0`), absent off Node. */
  readonly nodeVersion: string | undefined
  /** This process's memory in bytes (resident set, used heap, memory outside the heap); zeros off Node. */
  readonly memory: Effect.Effect<{ readonly rss: number; readonly heapUsed: number; readonly external: number }>
  /** Physical memory of the machine in bytes; 0 off Node (unknown). */
  readonly totalMemory: Effect.Effect<number>
  /**
   * Every address a local network interface holds, in interface order. A server bound to `0.0.0.0` or `::` is reachable
   * at each of them; a page a browser opens from one of them is served by this machine. Empty off Node.
   */
  readonly networkAddresses: Effect.Effect<ReadonlyArray<HostAddress>>
  /** The machine's name as the OS reports it (`m1-perso.local`, `cachyos-x8664-alex`); `undefined` off Node or when empty. */
  readonly hostname: Effect.Effect<string | undefined>
  /** `true` when the pid exists and this user may signal it. */
  readonly isAlive: (pid: number) => Effect.Effect<boolean>
  /** `true` while any member of the process group `pid` exists. */
  readonly isGroupAlive: (pid: number) => Effect.Effect<boolean>
  /** Signals the one process `pid`, not its group: a `notre serve` a test spawned shares its launcher's group. */
  readonly signal: (input: { readonly pid: number; readonly signal: HostSignal }) => Effect.Effect<void, HostSignalFailed>
  /** Signals the whole process group led by `pid`: a detached child's pid is its group id. */
  readonly signalGroup: (input: { readonly pid: number; readonly signal: HostSignal }) => Effect.Effect<void, HostSignalFailed>
  /**
   * Starts `command` detached from this process (its own process group, no console window on Windows), with `log` as its
   * stdout and stderr, and answers its pid. Effect's spawner has no way to hand a file to a child as its stdio, and a
   * shell redirection (`/bin/sh -c 'exec … >>log'`) does not exist on Windows.
   */
  readonly spawnDetached: (input: DetachedSpawn) => Effect.Effect<number, HostSpawnFailed>
  /** Emits each time this process receives `signal`; the handler is registered while the stream runs, and removed after. */
  readonly onSignal: (signal: HostSignal) => Stream.Stream<HostSignal>
  /** The code this process exits with once its work drains, without cutting pending output short. */
  readonly setExitCode: (code: number) => Effect.Effect<void>
}
