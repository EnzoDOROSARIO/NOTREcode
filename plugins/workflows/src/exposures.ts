import { exposeTools, type ToolExposure } from '@notrecode/runtime-contracts/exposure'
import { workflowsRun } from './contracts.ts'

const stepLine = '{id}  {state}  {thread|default:-}[[  {answer|firstLine|head:120}]][[  {reason}]]'

/**
 * The one operation on every channel from one declaration: agent tool, MCP tool, the generated `notre workflows run`
 * command with flags from the Schema, and a web palette action. The result is one line per step, because a workflow is
 * read as the plan it ran.
 */
const entries: ReadonlyArray<ToolExposure> = [
  {
    _tag: 'Tool',
    operation: workflowsRun.id,
    title: 'Run a workflow of steps',
    cli: { path: ['workflows', 'run'] },
    render: { _tag: 'Text', lines: [{ each: 'steps', lines: [stepLine] }] },
  },
]

export const exposures = exposeTools({ name: 'workflows', entries: [...entries] })
