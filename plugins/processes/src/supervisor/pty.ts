import { Host } from '@notrecode/host'
import { PortableCommands, type ShellWords } from '@notrecode/host/portable-commands'
import { Duration, Effect, FileSystem, Path, Schedule, Schema } from 'effect'

/**
 * The supervisor's one door to a pseudo-terminal. `effect/process` spawns pipes, never a terminal, so a shell that needs
 * line editing, colours and a size gets one from the runtime it runs in. On Node that is the prebuilt `@lydell/node-pty`
 * (darwin, linux and win32 binaries, no install script; ConPTY on Windows), imported only here and only when a terminal starts: a supervisor that
 * never opens one never loads the addon. Listed in `packages/transport/test/no-node-imports.test.ts`. On Bun (the release
 * binary and its supervisor) it is Bun's own PTY, `Bun.spawn({ terminal })`: node-pty loads there but loses the session's
 * output (oven-sh/bun#25822, `test/pty-runtime.system.test.ts`), and a binary has no platform package beside it anyway.
 */
export class PtyUnavailable extends Schema.TaggedError<PtyUnavailable>()('PtyUnavailable', { message: Schema.String, hint: Schema.String }) {}

export interface Pty {
  readonly pid: number
  readonly write: (data: string) => void
  readonly resize: (size: { readonly cols: number; readonly rows: number }) => void
  /** SIGHUP, as a terminal window closing sends it. */
  readonly hangUp: () => void
  readonly onData: (listener: (data: string) => void) => void
  readonly onExit: (listener: (exit: { readonly exitCode: number }) => void) => void
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** node-pty's own failure is a paragraph of npm advice; its first line names what is missing. */
const firstLine = (text: string) => text.split('\n', 1)[0] ?? text

interface PtyOptions {
  readonly command: string
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly cols: number
  readonly rows: number
}

const terminalEnv = (env: Readonly<Record<string, string>>) => ({ ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' })

/**
 * The program that runs the session's command and the environment it gets: `/bin/sh -c` on macOS and Linux; on Windows
 * the shell `shell: true` runs everywhere else in notrecode (Git for Windows' bash, else PowerShell), so a terminal and
 * a supervised process agree. Git Bash started from Windows has no `SHELL`, so a login terminal (`exec "${SHELL:-…}" -l`)
 * is given bash rather than the bare `sh`.
 */
const shellWords = Effect.fn('pty shell resolve')(function* (options: PtyOptions) {
  const host = yield* Host
  if (host.platform !== 'win32') return { words: { command: '/bin/sh', args: ['-c', options.command] } satisfies ShellWords, env: options.env }
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const shell = yield* PortableCommands.resolveWindowsShell({ fs, path })({ ...(yield* host.env), ...options.env })
  const env = shell.kind === 'posix' && (options.env['SHELL'] ?? '') === '' ? { ...options.env, SHELL: 'bash' } : options.env
  return { words: PortableCommands.shellInvocation(shell, options.command), env }
})

/** The part of Bun's API this adapter calls (Bun ≥ 1.3.5); typed here because the workspace carries no Bun types. */
interface BunTerminal {
  readonly write: (data: string) => number
  readonly resize: (cols: number, rows: number) => void
  readonly close: () => void
}

interface BunSubprocess {
  readonly pid: number
  readonly exited: Promise<number>
  /** Absent on a Bun older than 1.3.5, which ignores the `terminal` option and spawns pipes. */
  readonly terminal?: BunTerminal | undefined
  readonly kill: (signal?: string) => void
}

interface BunRuntime {
  readonly spawn: (
    command: ReadonlyArray<string>,
    options: {
      readonly cwd: string
      readonly env: Readonly<Record<string, string>>
      readonly terminal: {
        readonly cols: number
        readonly rows: number
        readonly name: string
        readonly data: (terminal: BunTerminal, data: Uint8Array) => void
        /** The PTY stream closed (EOF): every byte the session wrote has been delivered. */
        readonly exit: (terminal: BunTerminal) => void
      }
    },
  ) => BunSubprocess
}

const isBunRuntime = (value: unknown): value is BunRuntime =>
  typeof value === 'object' && value !== null && 'spawn' in value && typeof value.spawn === 'function'

const bunRuntime = (): BunRuntime | undefined => {
  const candidate: unknown = Object.getOwnPropertyDescriptor(globalThis, 'Bun')?.value
  return isBunRuntime(candidate) ? candidate : undefined
}

/**
 * A shell that exits while a background job still holds the terminal never sends EOF; past this the exit is reported
 * anyway, as node-pty does, and the terminal is closed.
 */
const eofGraceMs = 500

const bunPty = Effect.fn('pty spawn bun')(function* (bun: BunRuntime, options: PtyOptions, words: ShellWords) {
  const decoder = new TextDecoder()
  const pending: Array<string> = []
  let dataListener: ((data: string) => void) | undefined
  let exitListener: ((exit: { readonly exitCode: number }) => void) | undefined
  let processExit: number | undefined
  let streamClosed = false
  let reported: number | undefined
  let closeTerminal: (() => void) | undefined
  // Bun delivers output from the moment it spawns, before the caller attaches a listener; nothing is dropped meanwhile.
  const emit = (text: string) => {
    if (text === '') return
    if (dataListener === undefined) pending.push(text)
    else dataListener(text)
  }
  const finish = () => {
    if (processExit === undefined || !streamClosed || reported !== undefined) return
    reported = processExit
    emit(decoder.decode())
    closeTerminal?.()
    exitListener?.({ exitCode: reported })
  }
  const spawned = yield* Effect.try({
    try: () =>
      bun.spawn([words.command, ...words.args], {
        cwd: options.cwd,
        env: terminalEnv(options.env),
        terminal: {
          cols: options.cols,
          rows: options.rows,
          name: 'xterm-256color',
          data: (_terminal, bytes) => emit(decoder.decode(bytes, { stream: true })),
          exit: () => {
            streamClosed = true
            finish()
          },
        },
      }),
    catch: error =>
      new PtyUnavailable({ message: messageOf(error), hint: 'Check that the shell and the working directory exist, then open the terminal again.' }),
  })
  const terminal = spawned.terminal
  if (terminal === undefined) {
    spawned.kill('SIGKILL')
    // Bun's pseudo-terminal is POSIX only: a Windows binary has none to give, whatever its version.
    return yield* new PtyUnavailable(
      (yield* Host).platform === 'win32'
        ? {
            message: 'the Windows binary has no pseudo-terminal (Bun opens one on macOS and Linux only)',
            hint: 'Run `notre serve` from a checkout with Node (`node apps/cli/src/main.ts serve`) to open terminals on Windows; supervised processes run either way.',
          }
        : {
            message: 'this Bun has no pseudo-terminal (Bun.spawn ignored the terminal option)',
            hint: 'Upgrade notre (`notre upgrade`): its binary needs Bun 1.3.5 or newer to open a terminal.',
          },
    )
  }
  closeTerminal = () => terminal.close()
  yield* Effect.promise(() => spawned.exited).pipe(
    Effect.tap(code =>
      Effect.sync(() => {
        processExit = code
        finish()
      }),
    ),
    Effect.andThen(Effect.sleep(Duration.millis(eofGraceMs))),
    Effect.andThen(
      Effect.sync(() => {
        streamClosed = true
        finish()
      }),
    ),
    Effect.forkScoped,
  )
  const opened: Pty = {
    pid: spawned.pid,
    write: data => void terminal.write(data),
    resize: size => terminal.resize(size.cols, size.rows),
    hangUp: () => spawned.kill('SIGHUP'),
    onData: listener => {
      dataListener = listener
      for (const text of pending.splice(0)) listener(text)
    },
    onExit: listener => {
      exitListener = listener
      if (reported !== undefined) listener({ exitCode: reported })
    },
  }
  return opened
})

const nodePty = Effect.fn('pty spawn node')(function* (options: PtyOptions, words: ShellWords) {
  const binding = yield* Effect.tryPromise({
    try: () => import('@lydell/node-pty'),
    catch: error =>
      new PtyUnavailable({
        message: `no terminal binding for this machine: ${firstLine(messageOf(error))}`,
        hint: 'Reinstall notre from its checkout (`pnpm install`, then `node apps/cli/build.ts --no-binaries`) so the terminal binding for this platform ships beside it, then open the terminal again.',
      }),
  })
  const pty = yield* Effect.try({
    try: () =>
      binding.spawn(words.command, [...words.args], {
        name: 'xterm-256color',
        cols: options.cols,
        rows: options.rows,
        cwd: options.cwd,
        env: terminalEnv(options.env),
      }),
    catch: error =>
      new PtyUnavailable({ message: messageOf(error), hint: 'Check that the shell and the working directory exist, then open the terminal again.' }),
  })
  const windows = (yield* Host).platform === 'win32'
  // Output is kept from the first byte, before the caller attaches a listener: on Windows the wait for the pid below lets
  // the shell write meanwhile.
  const pending: Array<string> = []
  let dataListener: ((data: string) => void) | undefined
  let exited: { readonly exitCode: number } | undefined
  let exitListener: ((exit: { readonly exitCode: number }) => void) | undefined
  pty.onData(data => (dataListener === undefined ? pending.push(data) : dataListener(data)))
  pty.onExit(exit => {
    exited = { exitCode: exit.exitCode }
    exitListener?.(exited)
  })
  // ConPTY names the shell's pid only once its agent connected (node-pty reads 0 until then), and a pid of 0 is no
  // process to stop: wait for the real one, briefly.
  const pid = windows
    ? yield* Effect.sync(() => pty.pid).pipe(
        Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: current => current > 0 || exited !== undefined }),
        Effect.timeoutOption('5 seconds'),
        Effect.map(found => (found._tag === 'Some' ? found.value : pty.pid)),
      )
    : pty.pid
  const opened: Pty = {
    pid,
    write: data => pty.write(data),
    resize: size => pty.resize(size.cols, size.rows),
    // ConPTY takes no signal: closing the pseudo-console is Windows' hang-up, and node-pty throws on a signal name there.
    hangUp: () => (windows ? pty.kill() : pty.kill('SIGHUP')),
    onData: listener => {
      dataListener = listener
      for (const text of pending.splice(0)) listener(text)
    },
    onExit: listener => {
      exitListener = listener
      if (exited !== undefined) listener(exited)
    },
  }
  return opened
})

/**
 * A terminal from the runtime this process runs in: Bun's own PTY under Bun, `@lydell/node-pty` under Node. The scope
 * owns the Bun session's exit watch; close it once the terminal is done with (the supervisor's session scope does).
 */
export const spawnPty = Effect.fn('pty spawn')(function* (options: PtyOptions) {
  const { words, env } = yield* shellWords(options)
  const bun = bunRuntime()
  return yield* bun === undefined ? nodePty({ ...options, env }, words) : bunPty(bun, { ...options, env }, words)
})
