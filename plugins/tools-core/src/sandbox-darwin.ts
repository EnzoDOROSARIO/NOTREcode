/* oxlint-disable antislop/no-export-bag -- this module is the one macOS sandbox seam: `sandbox.ts` builds the profile, the command and the real paths from it, and its test checks the same three, so folding them into a class would only put a level between the mechanism and its proof. */
import { denyNetworkProfile } from '@notrecode/host'
import { Effect, type FileSystem } from 'effect'

/**
 * Absolute paths only, like the plugin host's network wrapper: a PATH lookup could pick a look-alike. macOS ships this
 * one; Apple deprecated it without removing it, and the plugin host already denies a child's network with it.
 */
export const sandboxExecCandidates = ['/usr/bin/sandbox-exec'] as const

/** What `denyNetworkProfile` starts with, and what a profile that grants the network starts from. */
const seatbeltHeader = '(version 1)(allow default)'

/**
 * The writes a shell needs outside the workspace to work at all: a redirect to `/dev/null`, the standard streams when
 * they are a terminal, the random source, and the helper `sandbox-exec` opens for the command it starts.
 */
const deviceWrites = ['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', '/dev/zero', '/dev/dtracehelper']

/**
 * One SBPL literal. A quote or a backslash in a path would end the literal it sits in and let the rest of the path be
 * read as another rule.
 */
const sbplLiteral = (text: string) => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`

/** One shell word: bare when it cannot be misread, single-quoted otherwise, the same rule `sandbox-settings.ts` uses. */
const quoteShell = (word: string) => (/^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`)

export interface SeatbeltInvocation {
  /** The workspace root, writable at its own path. A real path: Seatbelt matches the path the kernel resolved. */
  readonly root: string
  /** The real path of each granted write. */
  readonly allowWrite: ReadonlyArray<string>
  readonly network: boolean
}

/**
 * The Seatbelt profile: everything is allowed, then writes are narrowed to the workspace, each granted path and the
 * devices above, and the network is denied unless it is granted. A later rule overrides a broader one before it, so the
 * `allow` list reopens exactly those paths. Reads stay unrestricted, and there is no private `/tmp`: this mechanism has
 * no mounts, so the host's temporary directories are readable and writable only when one is granted.
 */
export const seatbeltProfile = (invocation: SeatbeltInvocation) =>
  [
    // The one rule that denies a socket is the plugin host's export, so the two mechanisms cannot drift apart.
    invocation.network ? seatbeltHeader : denyNetworkProfile,
    '(deny file-write*)',
    `(allow file-write* ${[invocation.root, ...invocation.allowWrite]
      .map(path => `(subpath ${sbplLiteral(path)})`)
      .concat(deviceWrites.map(device => `(literal ${sbplLiteral(device)})`))
      .join(' ')})`,
  ].join('')

/**
 * The command string `shell.run` receives: the profile travels inline (`-p`), which leaves no file to clean up, then
 * `/bin/sh -c` runs the command exactly as it would unsandboxed. The spawn's own `cwd` is already the resolved one.
 */
export const sandboxExecCommand = (invocation: { readonly sandboxExec: string; readonly profile: string; readonly command: string }) =>
  [invocation.sandboxExec, '-p', invocation.profile, '/bin/sh', '-c', invocation.command].map(quoteShell).join(' ')

/**
 * The real path of each path the profile names, in order: a granted `/tmp/x` is really `/private/tmp/x`, and a rule
 * matching nothing would silently grant nothing. A path that cannot be resolved keeps the path it was given.
 */
export const resolvedPaths = (options: { readonly fs: FileSystem.FileSystem; readonly paths: ReadonlyArray<string> }) =>
  Effect.forEach(options.paths, path => options.fs.realPath(path).pipe(Effect.orElseSucceed(() => path)))
