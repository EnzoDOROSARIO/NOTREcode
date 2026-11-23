import { contribute, definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'
import { toolOperations, workspaceRoot } from './contracts.ts'
import { fsContributions } from './fs-tools.ts'
import { defaultLimits, type ToolLimits } from './limits.ts'
import { makeReadLedger } from './read-ledger.ts'
import { type ShellOptions, shellContributions } from './shell.ts'
import { makeResolver, Workspace } from './workspace.ts'

export interface ToolsCoreOptions {
  readonly limits?: Partial<ToolLimits>
  readonly shell?: Partial<ShellOptions>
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
      const files = yield* fsContributions({ resolve, ledger: makeReadLedger(), limits })
      const shell = yield* shellContributions({ resolve, limits, shell: options.shell })
      return [root, ...files, ...shell]
    }),
  })
