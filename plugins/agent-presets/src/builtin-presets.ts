import type { AgentPreset } from './contracts.ts'

/** Reads and lookups a read-only role keeps: files, code intelligence, notes, its own catalog search and the user. */
const readOnlyTools = [
  'fs.read',
  'fs.glob',
  'fs.grep',
  'code.diagnostics',
  'code.symbols',
  'memory.search',
  'checkpoints.list',
  'processes.list',
  'processes.logs',
  'tools.search',
  'questions.ask',
  'todos.*',
]

/**
 * The two roles every installation has. `reviewer` and `planner` are the roles plans/09 gives review gates and plan
 * mode; as presets they become a choice per thread instead of a mode. A home, project or config preset with the same id
 * replaces them whole.
 */
export const builtinPresets: ReadonlyArray<AgentPreset> = [
  {
    id: 'reviewer',
    name: 'Reviewer',
    description: 'Reads the change and reports problems ranked by impact; never edits.',
    instructions: [
      'You are reviewing, not building. Read the change and the code around it, then report findings ranked by impact:',
      'correctness, security, data loss, then maintainability. Cite file and line for each finding and say how to fix it.',
      'Do not edit files or run commands that change the workspace.',
    ].join(' '),
    tools: { allow: readOnlyTools },
    approvals: 'ask',
    tags: ['review', 'read-only'],
  },
  {
    id: 'planner',
    name: 'Planner',
    description: 'Explores the code and answers with a step-by-step plan; never edits.',
    instructions: [
      'You are planning, not building. Explore what you need, then answer with a plan: the goal, the changes file by file,',
      'how each is verified, and the open questions. Do not edit files or run commands that change the workspace.',
    ].join(' '),
    tools: { allow: readOnlyTools },
    budget: { maxSteps: 30 },
    tags: ['plan', 'read-only'],
  },
]
