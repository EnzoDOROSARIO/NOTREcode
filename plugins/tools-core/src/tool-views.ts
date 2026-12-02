import type { ToolView } from '@maocode/runtime-contracts/ui'

/**
 * How the timeline draws this plugin's tool rows (`ToolView`): a label a person reads, the one line that sums up the
 * call, and the one that sums up its answer. Data only, so the row draws with no chunk; the core tools go through the
 * same contribution as any plugin's (PRINCIPLES 11).
 */
const view = (tool: string, label: string, summary: ReadonlyArray<string>, result: ReadonlyArray<string> = []): ToolView => ({
  _tag: 'ToolView',
  plugin: 'tools-core',
  id: `tools-core.view.${tool}`,
  tool,
  label,
  summary,
  result,
})

export const toolViews: ReadonlyArray<ToolView> = [
  view('fs.read', 'Read', ['{input.path}'], ['{output.note}']),
  view('fs.write', 'Write', ['{input.path}'], ['{output.bytes} bytes']),
  view('fs.edit', 'Edit', ['{input.path}'], ['{input.edits.length} edits']),
  view('fs.applyPatch', 'Patch', [], ['{output.changes.length} files']),
  view('fs.glob', 'Glob', ['{input.pattern} in {input.path}', '{input.pattern}'], ['{output.total} files']),
  view('fs.grep', 'Grep', ['{input.pattern} in {input.path}', '{input.pattern}'], ['{output.total} matches']),
  view('shell.run', 'Run', ['{input.command}'], ['exit {output.exitCode}', '{output.status}']),
  view('shell.output', 'Job output', ['{input.jobId}'], ['exit {output.exitCode}', '{output.status}']),
  view('shell.kill', 'Stop job', ['{input.jobId}']),
]
