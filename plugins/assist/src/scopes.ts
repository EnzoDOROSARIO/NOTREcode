/**
 * The host's side of a help session: what a helper's agent may reach on this machine, and how the host hears about it.
 *
 * A scope is a closed noun the host picks before pairing (`read`, `files`, `shell`), never a free-form exposure list: the
 * person being helped should not have to remember operation ids. Reads are queries and subscriptions (they change
 * nothing), changes are mutations, so the split is the operation's own kind and every operation family
 * (`fs.*`, `shell.*`, `processes.*`) lands on the right side without this module naming each one twice.
 */

/** The scopes a host can grant, narrowest first. */
export type AssistScope = 'read' | 'files' | 'shell'

/** The operations each scope exposes to the helper's device. */
const scopeOperationsById = {
  // Reads: file contents, search, background job output, the workspace root. No process management, no commands.
  read: new Set(['fs.read', 'fs.glob', 'fs.grep', 'shell.output', 'workspace.root', 'processes.list', 'processes.logs', 'processes.follow']),
  // Reads plus file changes. Paths are resolved by the tools' own workspace root, so a helper never edits outside it.
  files: new Set([
    'fs.read',
    'fs.glob',
    'fs.grep',
    'shell.output',
    'workspace.root',
    'processes.list',
    'processes.logs',
    'processes.follow',
    'fs.write',
    'fs.edit',
    'fs.applyPatch',
  ]),
  // Everything: reads, file changes, commands and process control. The consent screen says this is the account's shell.
  shell: new Set([
    'fs.read',
    'fs.glob',
    'fs.grep',
    'shell.output',
    'workspace.root',
    'processes.list',
    'processes.logs',
    'processes.follow',
    'fs.write',
    'fs.edit',
    'fs.applyPatch',
    'shell.run',
    'shell.kill',
    'processes.start',
    'processes.stop',
    'processes.restart',
    'processes.shutdown',
  ]),
} satisfies Record<AssistScope, ReadonlySet<string>>

/** The scopes' vocabulary and operation sets, in one place: what `mao get-help --scope` and the guard both read. */
export class AssistScopes {
  /** The scopes a host can grant, narrowest first (the CLI's `--scope` choices). */
  static readonly all = ['read', 'files', 'shell'] as const

  /** The operation ids a scope exposes: what `devices.pair` gets as the helper's exposure. */
  static operations(scope: AssistScope): ReadonlySet<string> {
    return scopeOperationsById[scope]
  }

  /**
   * Every operation any scope can expose. The session's admit guard is contributed for exactly these, never for every
   * operation in the installation: a guard on everything would decide about operations a help session cannot grant.
   */
  static get assisted(): ReadonlySet<string> {
    return scopeOperationsById.shell
  }

  /** Whether an operation only reads. Queries and subscriptions change nothing, so the host never has to answer. */
  static isRead(operation: { readonly kind: string }): boolean {
    return operation.kind !== 'mutation'
  }

  /** The consent screen's description of a scope, as the host reads it before anything dials. */
  static describe(scope: AssistScope): string {
    switch (scope) {
      case 'read':
        return 'reads files, searches them and reads shell output; changes nothing'
      case 'files':
        return 'reads files, and creates, edits, moves or deletes files under the workspace root'
      case 'shell':
        return 'reads files, changes files, runs shell commands and manages processes: your whole user account, not just this project'
    }
  }
}
