import type { ExternalProtocol, ExternalToolView } from '@maocode/agent-runtime-contracts'
import type { ToolView } from '@maocode/runtime-contracts/ui'

/** The groups maocode's own tools count in (tools-core), so a CLI's calls group with them: "Ran 2 commands". */
export const cliActivity = {
  ran: { verb: 'Ran', one: 'command', many: 'commands' },
  read: { verb: 'Read', one: 'file', many: 'files' },
  wrote: { verb: 'Wrote', one: 'file', many: 'files' },
  edited: { verb: 'Edited', one: 'file', many: 'files' },
  searched: { verb: 'Searched', one: 'time', many: 'times' },
} as const satisfies Record<string, NonNullable<ExternalToolView['activity']>>

/** The rows `codexEvents` and the app-server post (`shell`, `file_change`, `web_search`). */
export const codexToolViews: ReadonlyArray<ExternalToolView> = [
  { tool: 'shell', label: 'Run', summary: ['{input.command}'], result: ['exit {output.exitCode}', '{output.status}'], activity: cliActivity.ran },
  { tool: 'file_change', label: 'Edit', result: ['{output.status}'], activity: cliActivity.edited },
  { tool: 'web_search', label: 'Search the web', summary: ['{input.query}'], activity: cliActivity.searched },
]

/** The `ToolView` contributions of the runtime `plugin` for its protocol's tools. */
export const cliToolViews = (plugin: string, protocol: ExternalProtocol): ReadonlyArray<ToolView> =>
  (protocol.toolViews ?? []).map(view => ({ _tag: 'ToolView', plugin, id: `${plugin}.view.${view.tool}`, ...view }))
