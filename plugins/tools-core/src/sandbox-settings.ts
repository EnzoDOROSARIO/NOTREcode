import { Schema } from 'effect'

/**
 * `off` runs a command exactly as it always has; `enforce` runs it inside an OS sandbox and refuses when no sandbox is
 * available, so a command never falls back to an unsandboxed run.
 */
const sandboxModes = ['off', 'enforce'] as const
type SandboxMode = (typeof sandboxModes)[number]

const megabyte = 1_024 * 1_024

const capMb = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

/**
 * `plugins.builtin.tools.config.sandbox`: how far a shell command is confined. Every field is optional, so a project file
 * sets only what it changes and the rest keeps its default.
 */
export const SandboxOptions = Schema.Struct({
  mode: Schema.optionalKey(Schema.Literals(sandboxModes)).annotate({
    description: '`off` (default) runs a command as before; `enforce` runs it in the OS sandbox and refuses, with the next step, when no sandbox is available.',
  }),
  network: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Grant the command the network. Default false: a private network namespace with no route out.',
  }),
  allowWrite: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
    description: 'Absolute paths the command may also write, besides the workspace root. Each must exist. Default none.',
  }),
  memoryMb: Schema.optionalKey(capMb).annotate({ description: 'Cap on the address space (`RLIMIT_AS`). Unset by default.' }),
  fileSizeMb: Schema.optionalKey(capMb).annotate({ description: 'Cap on one written file (`RLIMIT_FSIZE`). Unset by default.' }),
  openFiles: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
    description: 'Cap on open file descriptors (`RLIMIT_NOFILE`). Unset by default.',
  }),
  processes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
    description: 'Cap on processes of this user id (`RLIMIT_NPROC`), so it counts the whole account, not this command. Unset by default.',
  }),
  bwrap: Schema.optionalKey(Schema.String).annotate({
    description: 'The bubblewrap binary to run. Discovered at `/usr/bin/bwrap`, `/bin/bwrap` or a Nix profile by default.',
  }),
})
export type SandboxOptions = typeof SandboxOptions.Type

/** What the kernel enforces through `prlimit`, in the units the OS takes. */
interface SandboxCaps {
  readonly memoryBytes?: number
  readonly fileSizeBytes?: number
  readonly openFiles?: number
  readonly processes?: number
}

/** `SandboxOptions` with every default resolved, which is what the contributions read. */
export interface ResolvedSandbox {
  readonly mode: SandboxMode
  readonly network: boolean
  readonly allowWrite: ReadonlyArray<string>
  readonly caps: SandboxCaps
  /** Whether any cap is set, which is what decides if `prlimit` has to run at all. */
  readonly capped: boolean
  readonly bwrap: string | undefined
}

/** The caps while they are built up: a named contract, so a limit is added only when its option was set. */
interface PendingCaps {
  memoryBytes?: number
  fileSizeBytes?: number
  openFiles?: number
  processes?: number
}

/** Resolves the defaults once, so a call reads plain values: `off`, no network, no extra writable path, no cap. */
export const resolveSandbox = (options: SandboxOptions | undefined): ResolvedSandbox => {
  const caps: PendingCaps = {}
  if (options?.memoryMb !== undefined) caps.memoryBytes = options.memoryMb * megabyte
  if (options?.fileSizeMb !== undefined) caps.fileSizeBytes = options.fileSizeMb * megabyte
  if (options?.openFiles !== undefined) caps.openFiles = options.openFiles
  if (options?.processes !== undefined) caps.processes = options.processes
  return {
    mode: options?.mode ?? 'off',
    network: options?.network ?? false,
    allowWrite: options?.allowWrite ?? [],
    caps,
    capped: Object.keys(caps).length > 0,
    bwrap: options?.bwrap,
  }
}

/** One shell word: bare when it cannot be misread, single-quoted otherwise. */
const quoteShell = (word: string) => (/^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)

/** The `prlimit` flags for the caps a call set. */
const capArguments = (caps: SandboxCaps): ReadonlyArray<string> => [
  ...(caps.memoryBytes === undefined ? [] : [`--as=${caps.memoryBytes}`]),
  ...(caps.fileSizeBytes === undefined ? [] : [`--fsize=${caps.fileSizeBytes}`]),
  ...(caps.openFiles === undefined ? [] : [`--nofile=${caps.openFiles}`]),
  ...(caps.processes === undefined ? [] : [`--nproc=${caps.processes}`]),
]

export interface SandboxInvocation {
  /** The workspace root, bound read-write at its own path. */
  readonly root: string
  /** Absolute `cwd` of the command: already inside `root`. */
  readonly cwd: string
  readonly command: string
  readonly network: boolean
  readonly allowWrite: ReadonlyArray<string>
  readonly caps: SandboxCaps
  readonly prlimit: string | undefined
}

/**
 * The command string `shell.run` receives, quoted for the `/bin/sh -c` that runs it: the whole disk read-only, the
 * workspace and each granted path read-write, a private `/tmp`, own PID/IPC/UTS namespaces, no network unless granted,
 * and the caps through `prlimit`.
 */
export const sandboxCommand = (options: SandboxInvocation & { readonly bwrap: string }) =>
  [
    options.bwrap,
    '--ro-bind',
    '/',
    '/',
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    '--bind',
    options.root,
    options.root,
    ...options.allowWrite.flatMap(granted => ['--bind', granted, granted]),
    '--chdir',
    options.cwd,
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    ...(options.network ? [] : ['--unshare-net']),
    '--die-with-parent',
    '--new-session',
    '--',
    ...(options.prlimit === undefined ? [] : [options.prlimit, ...capArguments(options.caps), '--']),
    '/bin/sh',
    '-c',
    options.command,
  ]
    .map(quoteShell)
    .join(' ')
