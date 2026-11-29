import { contribute } from '@maocode/kernel'
import { Effect, FileSystem, Option } from 'effect'
import { ShellFailure, type ShellRunResult, shellRun } from './contracts.ts'
import { type ResolvedSandbox, sandboxCommand } from './sandbox-settings.ts'
import type { Resolver } from './workspace.ts'

/** Absolute paths only, like the plugin host's network wrapper: a PATH lookup could pick a look-alike. */
const bwrapCandidates = ['/usr/bin/bwrap', '/bin/bwrap', '/run/current-system/sw/bin/bwrap']
const prlimitCandidates = ['/usr/bin/prlimit', '/bin/prlimit', '/run/current-system/sw/bin/prlimit']

/** The one next step a refused, unsandboxed command names: install the tool, or turn the sandbox off on purpose. */
const installHint =
  'The sandbox runs on Linux only. Install bubblewrap (`sudo pacman -S bubblewrap` on Arch, `sudo apt install bubblewrap` on Debian), or turn the sandbox off with `mao config set tools.sandbox \'{"mode":"off"}\'`.'

const noSandbox = (command: string, reason: string) =>
  new ShellFailure({
    command,
    message: `shell.run is configured to run inside the OS sandbox (mode: enforce), but ${reason}; the command did not run.`,
    hint: installHint,
  })

const missingPath = (command: string, path: string) =>
  new ShellFailure({
    command,
    message: `shell.run cannot start the sandbox: the extra writable path ${path} does not exist, so it cannot be bound into it; the command did not run.`,
    hint: `Create ${path}, or set the list again without it: \`mao config set tools.sandbox '{"mode":"enforce","allowWrite":[]}'\`.`,
  })

const readOnlyHint =
  'shell-sandbox: the rest of the disk is read-only inside the sandbox, so that write was refused. Grant a path with `mao config set tools.sandbox \'{"mode":"enforce","allowWrite":["<path>"]}\'`, or write inside the workspace.'

/** What a stream says when the sandbox's read-only view refused a write. */
const readOnlyRefusal = /Read-only file system|EROFS/u

/** Appends the way out to a command that lost a write to the read-only view, once. */
const withRefusalHint = (output: ShellRunResult): ShellRunResult => {
  if (output._tag !== 'Completed' || output.exitCode === 0) return output
  if (!readOnlyRefusal.test(output.stderr) || output.stderr.includes('shell-sandbox:')) return output
  return { ...output, stderr: `${output.stderr.trimEnd()}\n${readOnlyHint}\n` }
}

/**
 * The first binary that exists among the candidates, or the configured one when it is there. A configured path that is
 * missing resolves to nothing too, so the refusal names it instead of the shell failing with a bare 127.
 */
const findBinary = (options: { readonly fs: FileSystem.FileSystem; readonly configured: string | undefined; readonly candidates: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const exists = (path: string) => options.fs.exists(path).pipe(Effect.orElseSucceed(() => false))
    const wanted = options.configured === undefined ? options.candidates : [options.configured]
    for (const candidate of wanted) {
      if (yield* exists(candidate)) return candidate
    }
    return undefined
  })

/** What `shell.run` compares against: the same input fields, with `command` rewritten into the sandboxed one. */
interface SandboxedShellRun {
  command: string
  cwd?: string
  timeoutMs?: number
  background?: boolean
}

/**
 * The sandbox as two contributions on `shell.run`, or nothing at all when `mode` is `off`: an unsandboxed call then costs
 * exactly what it did before. Binaries are discovered once, here; a missing one refuses each call instead of failing the
 * plugin's setup, which would take the file and shell tools down with it.
 */
export const sandboxContributions = (options: { readonly resolve: Resolver; readonly sandbox: ResolvedSandbox }) =>
  Effect.gen(function* () {
    const sandbox = options.sandbox
    if (sandbox.mode === 'off') return []
    const fs = yield* FileSystem.FileSystem
    const bwrap = yield* findBinary({ fs, configured: sandbox.bwrap, candidates: bwrapCandidates })
    const capped = sandbox.capped
    const prlimit = capped ? yield* findBinary({ fs, configured: undefined, candidates: prlimitCandidates }) : undefined
    const noBwrap =
      sandbox.bwrap === undefined
        ? 'no bubblewrap binary was found (`/usr/bin/bwrap`, `/bin/bwrap` or a Nix profile)'
        : `the bubblewrap binary ${sandbox.bwrap} does not exist`
    /** Why this call cannot be sandboxed, before anything is spawned: no binary runs it, so no fallback is taken. */
    const unusable = (command: string) => {
      if (bwrap === undefined) return Option.some(noSandbox(command, noBwrap))
      if (capped && prlimit === undefined)
        return Option.some(noSandbox(command, 'a resource cap is configured but no `prlimit` binary was found, so the cap could not be enforced'))
      return Option.none<ShellFailure>()
    }
    const prepare = contribute(shellRun).prepare({
      name: 'sandbox',
      band: 'policy',
      map: input =>
        Effect.gen(function* () {
          const refused = unusable(input.command)
          if (Option.isSome(refused)) return yield* Effect.fail(refused.value)
          const resolved = yield* options.resolve(input.cwd ?? '.')
          for (const granted of sandbox.allowWrite) {
            const exists = yield* fs.exists(granted).pipe(Effect.orElseSucceed(() => false))
            if (!exists) return yield* Effect.fail(missingPath(input.command, granted))
          }
          if (bwrap === undefined) return yield* Effect.fail(noSandbox(input.command, noBwrap))
          // A named contract instead of a spread: the wrapped command is the only field this changes.
          const sandboxed: SandboxedShellRun = {
            command: sandboxCommand({
              bwrap,
              root: resolved.root,
              cwd: resolved.absolute,
              command: input.command,
              network: sandbox.network,
              allowWrite: sandbox.allowWrite,
              caps: sandbox.caps,
              prlimit,
            }),
          }
          if (input.cwd !== undefined) sandboxed.cwd = input.cwd
          if (input.timeoutMs !== undefined) sandboxed.timeoutMs = input.timeoutMs
          if (input.background !== undefined) sandboxed.background = input.background
          return sandboxed
        }),
    })
    const hint = contribute(shellRun).finalize({
      name: 'sandbox-hint',
      map: (output: ShellRunResult) => Effect.succeed(withRefusalHint(output)),
    })
    return [prepare, hint]
  })
