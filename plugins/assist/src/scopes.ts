/**
 * The host's side of a help session: what a helper's agent may reach on this machine, and how the host hears about it.
 *
 * A scope is a closed noun the host picks before pairing (`read`, `files`, `shell`), never a free-form exposure list: the
 * person being helped should not have to remember operation ids. Reads are queries and subscriptions (they change
 * nothing), changes are mutations, so the split is the operation's own kind and every operation family
 * (`fs.*`, `shell.*`, `processes.*`) lands on the right side. Each wider scope extends the narrower one's list.
 */

/** The scopes a host can grant, narrowest first. */
export type AssistScope = 'read' | 'files' | 'shell'

// Reads: file contents, search, background job output, the workspace root and which processes run. No process logs:
// they print environment dumps and tokens, which is why `@default` leaves them to `@admin` too.
const readOperations = ['fs.read', 'fs.glob', 'fs.grep', 'shell.output', 'workspace.root', 'processes.list']
// Reads plus file changes. Paths are resolved by the tools' own workspace root, so a helper never edits outside it.
const fileOperations = [...readOperations, 'fs.write', 'fs.edit', 'fs.applyPatch']
// Everything: commands, process control and process logs. The consent screen says this is the account's shell.
const shellOperations = [
  ...fileOperations,
  'shell.run',
  'shell.kill',
  'processes.logs',
  'processes.follow',
  'processes.start',
  'processes.stop',
  'processes.restart',
  'processes.shutdown',
]

/** The operations each scope exposes to the helper's device. */
const scopeOperationsById = {
  read: new Set(readOperations),
  files: new Set(fileOperations),
  shell: new Set(shellOperations),
} satisfies Record<AssistScope, ReadonlySet<string>>

const scopeSummaries = {
  read: 'reads files, searches them, reads shell output and lists processes; changes nothing',
  files: 'reads files, and creates, edits, moves or deletes files under the workspace root',
  shell: 'reads files, changes files, runs shell commands, reads process logs and manages processes: your whole user account, not just this project',
} satisfies Record<AssistScope, string>

/** The scopes' vocabulary and operation sets, in one place: what `notre get-help --scope` and the guard both read. */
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

  /**
   * The scope a host grants knowing what the helper asked for: the same one or a narrower one, never a wider one. The host
   * of a `get-help --join` session never sees the helper's screen, so the blob is a request and this is the answer.
   */
  static narrow(asked: AssistScope, chosen: AssistScope | undefined): AssistScope {
    if (chosen === undefined) return asked
    return AssistScopes.all.indexOf(chosen) <= AssistScopes.all.indexOf(asked) ? chosen : asked
  }

  /** Whether an operation only reads. Queries and subscriptions change nothing, so the host never has to answer. */
  static isRead(operation: { readonly kind: string }): boolean {
    return operation.kind !== 'mutation'
  }

  /** The consent screen's description of a scope, with every operation it grants, as the host reads it before anything dials. */
  static describe(scope: AssistScope): string {
    return `${scopeSummaries[scope]} (grants ${[...scopeOperationsById[scope]].join(', ')})`
  }
}
