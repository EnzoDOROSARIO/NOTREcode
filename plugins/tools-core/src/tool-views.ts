import type { ToolApproval, ToolView, UiContribution } from '@notrecode/runtime-contracts/ui'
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

/** DSH's group words: "Ran 4 commands", "read 3 files", "edited 2 files", "searched 2 times". */
const ran = { verb: 'Ran', one: 'command', many: 'commands' }
const read = { verb: 'Read', one: 'file', many: 'files' }
const wrote = { verb: 'Wrote', one: 'file', many: 'files' }
const edited = { verb: 'Edited', one: 'file', many: 'files' }
const searched = { verb: 'Searched', one: 'time', many: 'times' }

/** What the approval card reads first for each call (Claude Code's and Codex's prompts): "Write notes.txt", "Run pnpm test". */
const outsideProject: NonNullable<ToolApproval['risk']>[number] = { when: 'outside-project', field: 'path', text: 'Outside the project' }
const pathTarget: NonNullable<ToolApproval['target']> = [{ field: 'path', read: 'path' }]

export const toolViews: ReadonlyArray<ToolView> = [
  { ...view('fs.read', 'Read', ['{input.path}'], ['{output.note}']), activity: read },
  {
    ...view('fs.write', 'Write', ['{input.path}'], ['{output.bytes} bytes']),
    activity: wrote,
    approval: { verb: 'Write', noun: 'a file', target: pathTarget, lines: { field: 'content', read: 'added' }, risk: [outsideProject] },
  },
  {
    ...view('fs.edit', 'Edit', ['{input.path}']),
    activity: edited,
    approval: { verb: 'Edit', noun: 'a file', target: pathTarget, lines: { field: 'edits', read: 'edits' }, risk: [outsideProject] },
  },
  {
    ...view('fs.applyPatch', 'Patch', [], ['{output.changes.length} changed']),
    activity: edited,
    approval: {
      verb: 'Patch',
      noun: 'files',
      target: [{ field: 'patch', read: 'patch-files' }],
      lines: { field: 'patch', read: 'patch' },
      risk: [
        { when: 'patch-deletes', field: 'patch', text: 'Deletes files' },
        { when: 'patch-outside', field: 'patch', text: 'Outside the project' },
      ],
    },
  },
  { ...view('fs.glob', 'Glob', ['{input.pattern} in {input.path}', '{input.pattern}'], ['{output.total} found']), activity: searched },
  { ...view('fs.grep', 'Grep', ['{input.pattern} in {input.path}', '{input.pattern}'], ['{output.total} found']), activity: searched },
  {
    ...view('shell.run', 'Run', ['{input.command}'], ['exit {output.exitCode}', '{output.status}']),
    activity: ran,
    approval: {
      verb: 'Run',
      noun: 'a command',
      target: [{ field: 'command', read: 'first-line' }],
      lines: { field: 'command', read: 'command' },
      risk: [
        { when: 'destructive-command', field: 'command', text: 'Deletes files' },
        { when: 'always', text: 'Runs a command' },
      ],
    },
  },
  view('shell.output', 'Job output', ['{input.jobId}'], ['exit {output.exitCode}', '{output.status}']),
  { ...view('shell.kill', 'Stop job', ['{input.jobId}']), approval: { verb: 'Stop', noun: 'a job', target: [{ field: 'jobId', read: 'text' }] } },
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
  source: { _tag: 'Island', module: '@notrecode/tools-core/ui/tool-body' },
}))

/** A plain chat's refused file or shell tool row: one click opens the thread's folder picker (`ui/folder-ask`). */
export const folderAsk: UiContribution = {
  _tag: 'SlotItem',
  plugin: 'tools-core',
  slot: 'timeline.tool.meta',
  id: 'tools-core.folder-ask',
  title: 'Pick a folder',
  source: { _tag: 'Island', module: '@notrecode/tools-core/ui/folder-ask' },
}
