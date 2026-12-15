import { Effect } from 'effect'
import { commandTable } from './command-table.ts'
import { exposedManifest } from './exposed/manifest.ts'
import { exposedPlan } from './exposed/plan.ts'

/** The exposed operations: the cached manifest (or the built-in snapshot), never a boot (a thin client has none to boot). */
const exposedOperations = exposedManifest.load({ mode: 'cached', boot: () => Effect.succeed([]) })

/** A row a `/` line may run: listed, and not a command that streams or owns a process. */
const runnable = (entry: { readonly hidden?: boolean | undefined; readonly repl?: false | undefined }) => entry.repl !== false && entry.hidden !== true

const shellCommand = (entry: { readonly path: string; readonly summary: string }) => ({ path: entry.path, summary: entry.summary })

/**
 * What the REPL loop (`@notrecode/cli-repl`'s `ReplShell`) reads from this CLI's tables, the same for the in-process REPL
 * and the thin one: each adds how a table command and a generated command run on its own backend.
 */
export const replShellCommands = {
  tableCommands: commandTable.filter(runnable).map(shellCommand),
  generatedCommands: Effect.map(exposedOperations, operations => exposedPlan.entries(exposedPlan.commands({ operations })).filter(runnable).map(shellCommand)),
  generatedFor: (operation: string) => Effect.map(exposedOperations, operations => exposedPlan.forOperation({ operations, operation })),
}
