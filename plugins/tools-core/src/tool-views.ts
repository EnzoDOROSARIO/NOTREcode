import type { ToolView, UiContribution } from '@maocode/runtime-contracts/ui'
import { bodyTools } from './ui/tool-body-data.ts'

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
  view('fs.edit', 'Edit', ['{input.path}']),
  view('fs.applyPatch', 'Patch', [], ['{output.changes.length} changed']),
  view('fs.glob', 'Glob', ['{input.pattern} in {input.path}', '{input.pattern}'], ['{output.total} found']),
  view('fs.grep', 'Grep', ['{input.pattern} in {input.path}', '{input.pattern}'], ['{output.total} found']),
  view('shell.run', 'Run', ['{input.command}'], ['exit {output.exitCode}', '{output.status}']),
  view('shell.output', 'Job output', ['{input.jobId}'], ['exit {output.exitCode}', '{output.status}']),
  view('shell.kill', 'Stop job', ['{input.jobId}']),
]

/**
 * What an opened row of these tools shows (`timeline.tool.body:<tool>`): one island for all of them, loaded from this
 * plugin's `./ui/tool-body` export the first time a row opens.
 */
export const toolBodies: ReadonlyArray<UiContribution> = bodyTools.map(tool => ({
  _tag: 'SlotItem',
  plugin: 'tools-core',
  slot: `timeline.tool.body:${tool}`,
  id: `tools-core.body.${tool}`,
  title: 'Tool call',
  source: { _tag: 'Island', module: '@maocode/tools-core/ui/tool-body' },
}))
