import { Host } from '@maocode/host'
import { contribute, definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'
import { shellEnvironment, toolOperations, workspaceRoot } from './contracts.ts'
import { type FileChangedOptions, makeFileChanged, resolveFileChanged } from './file-changed.ts'
import { fsContributions } from './fs-tools.ts'
import { defaultLimits, type ToolLimits } from './limits.ts'
import { makeReadLedger } from './read-ledger.ts'
import { type ResolvedSandbox, resolveSandbox, type SandboxOptions } from './sandbox-settings.ts'
import { sandboxContributions } from './sandbox.ts'
import { type ShellOptions, shellContributions } from './shell.ts'
import { makeResolver, Workspace } from './workspace.ts'

export interface ToolsCoreOptions {
  readonly limits?: Partial<ToolLimits>
  readonly shell?: Partial<ShellOptions>
  /** The OS sandbox around `shell.run`. Absent or `mode: off` adds nothing to the call. */
  readonly sandbox?: SandboxOptions
  /** Tell the next step which files it read changed on disk since. Off by default: `enabled` adds the contribution. */
  readonly fileChanged?: FileChangedOptions
}

/**
 * File and shell tools as operations. Needs `FileSystem`, `Path`, `ChildProcessSpawner` (all in `NodeServices.layer`),
 * `Workspace` and `ShellJobs` from the entry point. Approval is a separate plugin (`approvalsPlugin`).
 */
export const toolsCorePlugin = (options: ToolsCoreOptions = {}) =>
  definePlugin({
    id: 'tools-core',
    version: '1.0.0',
    operations: toolOperations,
    setup: Effect.gen(function* () {
      const workspace = yield* Workspace
      const limits = { ...defaultLimits, ...options.limits }
      const resolve = yield* makeResolver
      const root = contribute(workspaceRoot).impl({ name: 'installation-root', strength: 'default', run: () => Effect.succeed({ root: workspace.root }) })
      const fileChanged = resolveFileChanged(options.fileChanged)
      // One ledger for both: the guard reads it, and the reminder reads the same receipts. Off, no receipt carries a
      // read time and the generation gets no contribution.
      const ledger = makeReadLedger({ readAt: fileChanged.enabled })
      const changed = fileChanged.enabled ? yield* makeFileChanged(fileChanged, ledger) : undefined
      const files = yield* fsContributions({ resolve, ledger, limits })
      const shell = yield* shellContributions({ resolve, limits, shell: options.shell })
      const sandbox: ResolvedSandbox = resolveSandbox(options.sandbox)
      const sandboxed = yield* sandboxContributions({ resolve, sandbox })
      // This process's environment is the fallback: a shared server replaces it per thread with the attached terminal's.
      const environment = contribute(shellEnvironment).impl({
        name: 'process-environment',
        strength: 'default',
        run: () =>
          Effect.gen(function* () {
            const env = yield* (yield* Host).env
            return { env: Object.fromEntries(Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]]))) }
          }),
      })
      return [root, ...files, ...shell, ...sandboxed, environment, ...(changed?.contributions ?? [])]
    }),
  })
